import { parseRigManifest } from 'banana-live2d-player';

const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512;

// 路径和操作由本地应用固定。模型的目标文本只供审批查看。
export async function inspectLocalRig(task, { signal }) {
  if (task.operation !== 'inspect_local_rig') throw new Error('Unsupported operation');
  let manifest;
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const response = await fetch('/model/rig.json', { signal });
    if (!response.ok) throw new Error('Rig fetch failed: ' + response.status);
    manifest = await response.json();
  } else {
    const fsModule = 'node:' + 'fs/promises';
    const { readFile } = await import(/* @vite-ignore */ fsModule);
    const raw = await readFile(new URL('../../public/model/rig.json', import.meta.url), { encoding: 'utf8', signal });
    manifest = JSON.parse(raw);
  }
  signal.throwIfAborted();
  const rig = parseRigManifest(manifest);
  return { layers: rig.parts.length, textures: new Set(rig.parts.map(part => part.src)).size };
}

// 每个控制器只属于一个会话。审批、发送和服务端确认分别记录。
export function createTaskController({
  execute = inspectLocalRig, stopSpeech = () => {}, onEvent = () => {}, cancelTimeoutMs = 1000,
} = {}) {
  const current = new Map(), keys = new Map();
  const snapshot = job => Object.freeze({ ...job.spec, status: job.status, delivery: job.delivery,
    eventId: job.eventId, result: structuredClone(job.result) });
  const emit = (type, job) => onEvent({ type, task: snapshot(job) });
  const owns = job => current.get(job.spec.taskId) === job && !job.controller.signal.aborted;

  function register(input, old) {
    const { taskId, revision = old ? old.spec.revision + 1 : 1, idempotencyKey,
      operation = 'inspect_local_rig', objective = '' } = input;
    if (!validId(taskId) || !validId(idempotencyKey) || !Number.isSafeInteger(revision) || revision < 1 ||
        operation !== 'inspect_local_rig' || typeof objective !== 'string') throw new TypeError('Invalid task');
    const spec = Object.freeze({ taskId, revision, idempotencyKey, operation, objective });
    const previous = keys.get(idempotencyKey);
    if (previous) {
      if (JSON.stringify(previous.spec) !== JSON.stringify(spec)) throw new Error('Idempotency conflict');
      return previous;
    }
    if (old && revision !== old.spec.revision + 1) throw new Error('Stale revision');
    if (current.has(taskId) && current.get(taskId) !== old) throw new Error('Task already registered');
    const job = { spec, status: 'proposed', delivery: 'held', controller: new AbortController() };
    current.set(taskId, job);
    keys.set(idempotencyKey, job);
    if (old) {
      old.replacedBy = job;
      cancel(old);
    }
    emit('task-proposed', job);
    return job;
  }
  function approveTask(taskId, revision) {
    const job = current.get(taskId);
    if (!job || !owns(job) || job.spec.revision !== revision) return null;
    if (job.handle) return job.handle;
    if (job.status !== 'proposed') return null;
    job.status = 'approved';
    const { signal } = job.controller;
    const done = Promise.resolve().then(async () => {
      if (!owns(job)) return;
      job.status = 'running';
      emit('task-running', job);
      if (!owns(job)) return;
      return execute(job.spec, { signal });
    }).then(result => settle(job, true, result), () => settle(job, false));
    job.handle = Object.freeze({ ...job.spec, done });
    emit('task-approved', job);
    return job.handle;
  }
  function settle(job, success, result) {
    if (!owns(job)) {
      if (job.status === 'cancelling') job.status = 'cancelled';
      emit('task-late-result-ignored', job);
      return { accepted: false };
    }
    job.status = success ? 'succeeded' : 'failed';
    job.result = success ? structuredClone(result) : undefined;
    emit('task-settled', job);
    return { accepted: true, status: job.status, result };
  }
  function cancel(job) {
    if (job.cancellation) return job.cancellation;
    const running = job.status === 'running';
    if (job.delivery === 'held') job.delivery = 'suppressed';
    if (job.delivery === 'sent') job.delivery = 'unknown';
    if (running) job.status = 'cancelling';
    else if (['proposed', 'approved'].includes(job.status)) job.status = 'cancelled';
    // abort 监听器可以同步重入，先冻结投递和取消句柄。
    job.cancellation = running ? new Promise(resolve => {
      const timer = setTimeout(() => {
        job.status = 'unknown';
        emit('task-cancel-timeout', job);
        resolve(snapshot(job));
      }, cancelTimeoutMs);
      job.handle.done.then(() => {
        clearTimeout(timer);
        resolve(snapshot(job));
      });
    }) : Promise.resolve(snapshot(job));
    job.controller.abort();
    emit('task-cancel-requested', job);
    return job.cancellation;
  }
  function reviseTask(oldId, input) {
    const old = current.get(oldId);
    if (!old) return null;
    if (old.replacedBy || old.spec.idempotencyKey === input.idempotencyKey) {
      const next = old.replacedBy ?? old;
      if (next.spec.idempotencyKey !== input.idempotencyKey) throw new Error('Revision already replaced');
      return snapshot(register({ ...input, revision: input.revision ?? next.spec.revision }));
    }
    const prior = keys.get(input.idempotencyKey);
    if (prior) throw new Error('Idempotency conflict');
    return snapshot(register(input, old));
  }
  function deliver(taskId, revision, send) {
    const job = current.get(taskId);
    if (!job || job.spec.revision !== revision || !owns(job) || job.delivery !== 'held' ||
        !['succeeded', 'failed'].includes(job.status)) return false;
    job.eventId = crypto.randomUUID();
    job.delivery = 'sent';
    const request = { action: 'session.commentary.append', delegation_id: taskId, event_id: job.eventId,
      status: job.status === 'succeeded' ? 'completed' : 'failed',
      content: job.status === 'succeeded' ? JSON.stringify(job.result) : 'Rig inspection failed' };
    try {
      if (send(request) === false) job.delivery = 'unknown';
    } catch (error) {
      job.delivery = 'unknown';
      throw error;
    }
    emit('task-delivery', job);
    return job.delivery === 'sent' || job.delivery === 'acknowledged';
  }
  return {
    proposeTask: spec => snapshot(register(spec)), approveTask,
    startTask(spec) {
      const job = register(spec);
      if (current.get(job.spec.taskId) !== job) return null;
      return approveTask(job.spec.taskId, job.spec.revision);
    },
    stopSpeech, reviseTask, deliver,
    cancelPending() {
      for (const job of current.values()) {
        if (['proposed', 'approved', 'running'].includes(job.status)) cancel(job);
      }
    },
    cancelTask(taskId, expectedRevision) {
      const job = current.get(taskId);
      if (!job || (expectedRevision !== undefined && expectedRevision !== job.spec.revision)) return Promise.resolve(null);
      return cancel(job);
    },
    acknowledge({ delegation_id, client_event_id }) {
      const job = current.get(delegation_id);
      if (!job || !owns(job) || job.delivery !== 'sent' || job.eventId !== client_event_id) return false;
      job.delivery = 'acknowledged';
      emit('task-delivery', job);
      return true;
    },
    getTask(taskId) {
      const job = current.get(taskId);
      return job ? snapshot(job) : null;
    },
  };
}

export function avatarGesture(gesture) {
  if (gesture !== 'nod' && gesture !== 'tilt') return null;
  const [axis, peak] = gesture === 'nod' ? ['ParamAngleY', -12] : ['ParamAngleZ', 10];
  return {
    version: 1, track: 'gesture', blendMode: 'add', mode: 'queue', durationSec: 0.42,
    keyframes: [
      { t: 0, params: { [axis]: 0 } },
      { t: 0.18, ease: 'easeInOut', params: { [axis]: peak } },
      { t: 0.42, ease: 'easeInOut', params: { [axis]: 0 } },
    ],
  };
}

// 只允许固定的状态接口和受限参数，不向角色驱动传递任意模型负载。
export function createAvatarToolDispatcher(origin) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error('Expected loopback Studio origin');
  }
  const calls = new Map();
  async function post(patch, action = 'state') {
    const requestId = crypto.randomUUID();
    const response = await fetch(origin + '/api/agent/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.timeout(2000), body: JSON.stringify({ version: 1, ...patch, target: 'primary', requestId }),
    });
    if (!response.ok) throw new Error('Agent unavailable');
    const receipt = await response.json();
    if (receipt.ok !== true || receipt.requestId !== requestId || receipt.target !== 'primary' ||
        receipt.deliveredTo !== 1) throw new Error('Unconfirmed avatar dispatch');
    return { dispatched: true };
  }
  async function perform({ name, arguments: encoded }) {
    const args = JSON.parse(encoded);
    if (name === 'avatar_capabilities') {
      const response = await fetch(origin + '/api/agent/capabilities', {
        redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      const primary = (await response.json()).clients?.find(client => client.primary);
      if (!response.ok || !primary) throw new Error('No primary avatar');
      return { expressions: primary.expressions };
    }
    if (name === 'avatar_express' && /^[\w-]{1,64}$/.test(args.expression) && typeof args.expression === 'string') {
      return post({ expression: args.expression });
    }
    if (name === 'avatar_look_at' && [args.x, args.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1)) {
      return post({ params: { ParamEyeBallX: args.x, ParamEyeBallY: args.y } });
    }
    if (name === 'avatar_gesture') {
      const gesture = avatarGesture(args.gesture);
      if (gesture) return post(gesture, 'perform');
    }
    throw new Error('Unsupported avatar command');
  }
  return call => {
    if (!validId(call?.call_id)) throw new TypeError('Missing call ID');
    if (!calls.has(call.call_id)) calls.set(call.call_id, perform(call));
    return calls.get(call.call_id);
  };
}
