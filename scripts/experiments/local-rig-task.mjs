import { loadRigFromUrl } from 'banana-live2d-player';
import { createDuplexSession } from './duplex-session.mjs';

// The only operation available to the offline UI. No path, command or tool
// arguments come from a delegation. Use Studio's own parser and URL resolver.
async function inspectLocalRig(signal, progress) {
  if (location.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) {
    throw new Error('Expected a loopback Studio origin');
  }
  const read = url => fetch(url, { signal, mode: 'same-origin', credentials: 'omit', redirect: 'error' });
  const rig = await loadRigFromUrl(location.origin + '/model/rig.json', { signal, fetch: read });
  const urls = new Set(rig.parts.map(part => part.src));
  let checked = 0, bytes = 0;
  for (const src of urls) {
    signal.throwIfAborted();
    const url = new URL(src);
    if (url.origin !== location.origin || url.username || url.password || url.search || url.hash ||
        !/^\/model\/parts\/[\w.-]+\.(png|webp)$/i.test(url.pathname)) {
      throw new TypeError('Expected a bundled part texture');
    }
    const response = await read(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url.pathname}`);
    const blob = await response.blob();
    signal.throwIfAborted();
    // Decode serially. At most one bitmap can outlive cancellation.
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    signal.throwIfAborted();
    bytes += blob.size;
    progress(++checked, urls.size);
  }
  return { modelName: rig.modelName, layers: rig.parts.length, textures: checked, bytes };
}

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 512;

/** One controller per offline experiment. Pass onTask to the provider host.
 * Only a user action calls start() or start(proposal). A provider cannot
 * choose the operation, add arguments or replace an active inspection.
 */
export function createLocalRigTask({ onEvent = () => {} } = {}) {
  let active = null, closed = false;
  const seen = new Set();
  const proposals = new Map();
  const session = createDuplexSession({
    runReadOnlyTask(_, { signal }) {
      const { revision } = active.handle;
      return inspectLocalRig(signal, (checked, total) =>
        onEvent({ type: 'task-progress', revision, checked, total }));
    },
    onEvent(event) {
      if (['task-completed', 'task-failed', 'task-retired'].includes(event.type)) {
        const proposal = active?.proposal;
        if (proposal && proposals.get(proposal.key)?.proposal === proposal) proposals.set(proposal.key, null);
        active = null;
      }
      onEvent(event);
    },
  });

  function onTask(event, { signal, canApprove } = {}) {
    if (closed || signal?.aborted || !validId(event?.sessionId)) return null;
    const { provider, sessionId, eventId, kind } = event;
    const moss = provider === 'moss';
    if (moss ? !validId(event.ownerTurnId) : !['openai-live', 'qwen-live'].includes(provider)) return null;
    const id = moss ? event.taskId : event.delegationId;
    if (!validId(id)) return null;
    const key = JSON.stringify([provider, sessionId, id]);
    const previous = proposals.get(key)?.proposal;
    if (moss && kind === 'cancelled') {
      if (!previous || previous.ownerTurnId !== event.ownerTurnId) return null;
      proposals.set(key, null);
      if (active?.proposal === previous) session.cancelTask();
      return null;
    }
    if (kind !== (moss ? 'created' : 'delegation') || !validId(eventId)) return null;
    const eventKey = JSON.stringify([provider, sessionId, eventId]);
    if (seen.has(eventKey) || seen.size >= 4096) return null;
    seen.add(eventKey);
    // Qwen may supplement the same delegation under a new event ID.
    if (provider !== 'qwen-live' && proposals.has(key)) return null;
    const proposal = Object.freeze({ key, provider, sessionId, eventId, id,
      ...(moss && { ownerTurnId: event.ownerTurnId }) });
    proposals.set(key, { proposal, canApprove });
    // A replay owns the invitation only. Work that the user accepted owns
    // its own signal and continues after playback ends.
    signal?.addEventListener('abort', () => {
      seen.delete(eventKey);
      const current = proposals.get(key);
      if (current?.proposal === proposal || current === null) proposals.delete(key);
    }, { once: true });
    onEvent({ type: 'task-proposed', proposal });
    return proposal;
  }

  function start(proposal) {
    if (closed) return null;
    if (active) return active.proposal === proposal ? active.handle : null;
    if (proposal !== undefined) {
      const pending = proposals.get(proposal?.key);
      if (!pending || pending.proposal !== proposal || pending.canApprove?.() === false) return null;
    }
    const job = { proposal };
    active = job;
    job.handle = session.startTask({});
    return job.handle;
  }
  return {
    onTask, start,
    cancel: () => !closed && session.cancelTask(),
    close() {
      closed = true;
      proposals.clear();
      seen.clear();
      return session.close();
    },
  };
}
