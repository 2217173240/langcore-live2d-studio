// Compiled only in a disposable, pinned copy of CPM-o admin-web.
import { useInteractionSessionStore, getBodyPlayout } from '../../store/interactionSession';
import { usePrompts } from '../../store/prompts';
import { fetchTasks } from '../../api/admin';
import { toDelegationStatus, isLiveDelegation, type TaskStatusLike } from '../../store/taskStop';
import type { PetStageHost } from './stage-contract';
import { createStage } from './banana.js';

export function attach(host: PetStageHost) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const sessions = useInteractionSessionStore;
  const stage = createStage(host, {
    driverUrl: 'ws://127.0.0.1:__BODY_PORT__/ws/agent-driver?role=pet',
    // Session store meters tick at 100ms. Also catch short playout edges
    // at draw time, without another timer, player or audio subscription.
    beforeFrame(wasPlaying: boolean) {
      if (wasPlaying !== !!getBodyPlayout()?.playing) sync();
    },
    dispose() { lifetime.abort(); },
  });
  const live = new Set<string>();
  // A duplicate or delayed /ws update cannot revive a settled job. Retain
  // only recent IDs for this mounted canvas, never task contents or history.
  const settled = new Set<string>();
  function retire(id: string) {
    settled.add(id);
    if (settled.size > 256) settled.delete(settled.values().next().value!);
  }
  let version = 0;
  let resultUntil = 0;
  let activityUntil = 0;
  let activity: 'progress' | 'tool_call' | 'tool_result' | 'control' | undefined;
  let previousFloor = '';
  let previousAction = '';
  let previousGeneration = -1;
  let previousCut = false;
  let result: 'done' | 'failed' | 'cancelled' | undefined;
  function report(key: string, value: unknown) {
    stage.sendObservation({
      id: crypto.randomUUID(), source: 'host', silent: true, atMs: Date.now(), ttlMs: 3000,
      data: { kind: 'fact', key, value },
    });
  }
  function sync(refresh = false) {
    if (signal.aborted) return;
    const state = sessions.getState();
    const active = state.status === 'connected' && state.session?.active === true && !state.followed;
    const sample = getBodyPlayout();
    const playing = active && !!sample?.playing;
    const cut = !!sample?.cut;
    const generation = sample?.generation ?? Math.max(0, previousGeneration);
    const interrupt = active && cut && (!previousCut || previousGeneration !== generation);
    previousGeneration = generation;
    previousCut = cut;
    const pendingPermission = usePrompts.getState().queue.length > 0;
    const phase = interrupt ? 'interrupted' : playing ? 'playing' : state.followed ? 'following'
      : state.error || state.session?.error ? 'error' : state.status === 'connecting' ? 'connecting'
      : !active ? 'idle' : state.muted ? 'muted' : state.units.at(-1)?.lane === 'think' ? 'thinking' : 'listening';
    const now = performance.now();
    if (now >= resultUntil) result = undefined;
    if (now >= activityUntil || !live.size) activity = undefined;
    const action = { running: live.size, pendingPermission, result, activity };
    stage.update({ active, muted: state.muted, playing, interrupt, ...action });
    const floor = {
      phase, generation, turn: sample?.turn, playedMs: sample?.playedMs ?? 0,
      rms: playing ? host.getPlaybackLevel() : 0, cut,
    };
    if (refresh || previousFloor !== JSON.stringify(floor)) {
      previousFloor = JSON.stringify(floor);
      report('floor', floor);
    }
    if (refresh || previousAction !== JSON.stringify(action)) {
      previousAction = JSON.stringify(action);
      report('action', action);
    }
  }

  // Observe the existing pet /ws feed, including Brain API jobs not present in
  // the voice transcript. No second subscription, task execution or task log.
  function task(event: Event) {
    const { delegationId, status } = (event as CustomEvent<TaskStatusLike>).detail;
    if (settled.has(delegationId)) return;
    const next = toDelegationStatus(status);
    if (isLiveDelegation(next)) {
      live.add(delegationId);
      activity = status === 'waiting_tool' ? 'tool_call' : status === 'cancelling' ? 'control' : 'progress';
      activityUntil = performance.now() + 1500;
      result = undefined;
    } else {
      live.delete(delegationId);
      retire(delegationId);
      result = next as typeof result;
      resultUntil = performance.now() + 3000;
    }
    version++;
    sync();
  }
  let pull = 0;
  // A healthy management socket won't replay a terminal event missed offline.
  // Retry failed snapshots on the existing refresh tick, never in parallel.
  const refreshMs = 1200;
  let retryAt = Infinity;
  let retryDelay = refreshMs;
  async function reconcile() {
    const ticket = ++pull;
    const revision = version;
    retryAt = Infinity;
    try {
      const rows = await fetchTasks();
      if (signal.aborted || ticket !== pull) return;
      retryDelay = refreshMs;
      if (version !== revision) {
        // A push superseded this snapshot. Refresh to include jobs which
        // started before this canvas existed and were absent from the push.
        void reconcile();
        return;
      }
      // Recover a terminal signal lost in a /ws outage only for jobs this
      // stage saw running. Never animate historical results on first mount.
      const missed = rows.find(row => live.has(row.id) && !isLiveDelegation(toDelegationStatus(row.status)));
      if (missed) {
        result = toDelegationStatus(missed.status) as typeof result;
        resultUntil = performance.now() + 3000;
      }
      live.clear();
      for (const row of rows) {
        if (!isLiveDelegation(toDelegationStatus(row.status))) {
          if (settled.size < 256 || row === missed) retire(row.id);
        } else if (!settled.has(row.id)) live.add(row.id);
      }
      sync();
    } catch {
      if (signal.aborted || ticket !== pull) return;
      retryAt = performance.now() + retryDelay;
      retryDelay = Math.min(30000, retryDelay * 2);
    }
  }
  window.addEventListener('pet:task', task, { signal });
  window.addEventListener('pet:admin-open', reconcile, { signal });
  window.addEventListener('pet:playout-cut', () => sync(), { signal });
  const offSession = sessions.subscribe((state, prev) => {
    // Use only the latest edge, never expose task contents or tool arguments.
    if (state.delegationMessages !== prev.delegationMessages) {
      for (const id of live) {
        const row = state.delegationMessages[id]?.at(-1);
        if (!row || row.seq <= (prev.delegationMessages[id]?.at(-1)?.seq ?? 0)) continue;
        if (row.kind === 'progress' || row.kind === 'control' || row.kind === 'tool_call' || row.kind === 'tool_result') {
          activity = row.kind;
          activityUntil = performance.now() + 1500;
        }
      }
    }
    sync();
  });
  const offPrompts = usePrompts.subscribe(() => sync());
  const refresh = window.setInterval(() => {
    if (performance.now() >= retryAt) void reconcile();
    sync(true);
  }, refreshMs);
  signal.addEventListener('abort', () => {
    offSession();
    offPrompts();
    window.clearInterval(refresh);
  });
  void reconcile();
  sync();
  return stage;
}
