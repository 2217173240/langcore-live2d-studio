/** Local, clip-based baseline for duplex conversation orchestration.
 * No microphone, provider transport or tool grants. Task revisions are safe only
 * for read-only work: once a side effect commits, abort() cannot undo it.
 */

export function createLocalAvatarBridge(origin, fetchImpl = fetch) {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The experiment requires a loopback Studio origin');
  }
  async function post(path, payload) {
    const response = await fetchImpl(new URL('/api/agent/' + path, url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const receipt = await response.json();
    if (!response.ok || !receipt.ok) {
      throw new Error('Agent Driver ' + path + ': ' + (receipt.error ?? response.status));
    }
    // Agent Driver can acknowledge an interrupt even with no primary client.
    if (receipt.requestId !== payload.requestId || receipt.target !== 'primary' || receipt.deliveredTo !== 1) {
      throw new Error('Agent Driver ' + path + ': unconfirmed primary dispatch');
    }
    if (path === 'perform' && (typeof receipt.audioOwnerClientId !== 'string' || !receipt.audioOwnerClientId.trim())) {
      throw new Error('No single playback owner');
    }
    return receipt;
  }
  return {
    // Only speech from the experiment, not arbitrary commands from a model.
    perform: (requestId, speech) => {
      if (typeof speech?.audioBase64 !== 'string' || !speech.audioBase64 || speech.audioUrl) {
        throw new Error('Offline experiment accepts only local base64 WAV clips');
      }
      return post('perform', {
        requestId, target: 'primary', mode: 'interrupt',
        speech: { audioBase64: speech.audioBase64, audioMime: 'audio/wav' },
      });
    },
    // Follows work held by the former primary after a Studio/Pet handoff.
    interrupt: requestId => post('interrupt', { requestId, target: 'primary', resetState: false }),
  };
}

export function createDuplexSession({ avatar, runReadOnlyTask, onEvent = () => {}, clock = () => performance.now() }) {
  const prefix = 'duplex-' + crypto.randomUUID();
  let speechGeneration = 0;
  let revision = 0;
  let speechPermit = null;
  let activeTask = null;
  let commands = Promise.resolve();
  let closed = false;
  // A task-only session has no output to stop. PCM hosts may expose just interrupt().
  const hasOutput = typeof avatar?.interrupt === 'function';
  let voiceEnabled = hasOutput;
  let voiceStop = Promise.resolve(null);
  let closePromise = null;
  let playbackUncertain = false;
  const emit = event => onEvent({ t: clock(), ...event });
  // Serialize dispatch, not work. A response already being posted must precede
  // a subsequent interrupt; local cancellation invalidates queued responses
  // synchronously, even while the previous POST is in flight.
  const send = operation => {
    const result = commands.then(operation);
    commands = result.catch(() => {});
    return result;
  };
  const requireOpen = () => {
    if (closed) throw new Error('Duplex experiment closed');
  };
  function beginSpeech() {
    requireOpen();
    if (!voiceEnabled || typeof avatar.perform !== 'function') throw new Error('Voice disabled');
    // The first local counter value repeats whenever the caller replaces a session.
    const generation = prefix + '-speech-' + ++speechGeneration;
    speechPermit = { generation, used: false };
    return generation;
  }
  function invalidateSpeech() {
    const generation = prefix + '-stop-' + ++speechGeneration;
    speechPermit = null;
    emit({ type: 'speech-invalidated', generation });
    return send(async () => {
      try {
        const receipt = await avatar.interrupt(generation);
        emit({ type: 'stop-dispatched', generation, receipt });
        // This receipt means the server sent an interrupt, NOT that the
        // renderer stopped output. The real browser test observes media time.
        return receipt;
      } catch (error) {
        playbackUncertain = true;
        throw error;
      }
    });
  }
  function publishSpeech(generation, speech) {
    requireOpen();
    const permit = speechPermit;
    if (!voiceEnabled || !permit || permit.generation !== generation || permit.used) {
      return Promise.resolve(false);
    }
    const payload = structuredClone(speech);
    permit.used = true;
    return send(async () => {
      if (speechPermit !== permit || closed) return false;
      if (playbackUncertain) throw new Error('Prior playback dispatch uncertain; reopen after stopping the renderer');
      try {
        const receipt = await avatar.perform(generation, payload);
        emit({ type: 'speech-dispatched', generation, receipt });
        return receipt;
      } catch (error) {
        // A lost HTTP response does not prove the clip was never dispatched.
        playbackUncertain = true;
        throw error;
      }
    });
  }
  function retireTask() {
    const old = activeTask;
    activeTask = null; // invalidate before calling abort listeners
    if (old) {
      old.controller.abort();
      emit({ type: 'task-retired', revision: old.revision });
    }
    return old;
  }
  function startTask(spec) {
    requireOpen();
    const input = structuredClone(spec);
    retireTask();
    // Abort listeners run synchronously and can tear down the session.
    requireOpen();
    const task = { revision: ++revision, input, controller: new AbortController() };
    activeTask = task;
    emit({ type: 'task-started', revision: task.revision });
    const ownsResult = () => !closed && activeTask === task && !task.controller.signal.aborted;
    const done = Promise.resolve().then(() => {
      // A synchronous abort listener can start another revision before
      // the outer replacement finishes. Only the current one may read.
      if (!ownsResult()) return;
      return runReadOnlyTask(structuredClone(input), { signal: task.controller.signal });
    }).then(result => {
      if (!ownsResult()) {
        emit({ type: 'task-late-result-ignored', revision: task.revision });
        return { accepted: false };
      }
      activeTask = null;
      emit({ type: 'task-completed', revision: task.revision, result });
      return { accepted: true, result };
    }, error => {
      if (!ownsResult()) {
        emit({ type: 'task-late-result-ignored', revision: task.revision });
        return { accepted: false };
      }
      activeTask = null;
      emit({ type: 'task-failed', revision: task.revision, error: String(error) });
      return { accepted: true, error };
    });
    return { revision: task.revision, done };
  }
  return {
    beginSpeech,
    publishSpeech,
    cutSpeech() {
      requireOpen();
      return voiceEnabled ? invalidateSpeech() : voiceStop;
    },
    // Voice can be disabled while the background work remains active. Only
    // explicitly enabling it again permits another response to be created.
    disableVoice() {
      requireOpen();
      if (voiceEnabled) {
        voiceEnabled = false;
        voiceStop = invalidateSpeech();
      }
      return voiceStop;
    },
    enableVoice() {
      requireOpen();
      if (!hasOutput) throw new Error('Voice disabled');
      voiceEnabled = true;
    },
    startTask,
    reviseTask(patch) {
      requireOpen();
      if (!activeTask) return null;
      return startTask({ ...activeTask.input, ...patch });
    },
    cancelTask() {
      requireOpen();
      return Boolean(retireTask());
    },
    close() {
      if (!closed) {
        closed = true;
        closePromise = voiceEnabled ? invalidateSpeech() : voiceStop;
        retireTask();
      }
      return closePromise;
    },
  };
}
