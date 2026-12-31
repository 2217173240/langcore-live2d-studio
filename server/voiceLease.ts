import type { OutputLease } from '../src/types/agentDriver.ts';

type LeaseOptions = {
  ttlMs?: number;
  /** Synchronous cut, before a replacement may acquire the output. */
  onCut?: (previous: OutputLease, reason: string) => void;
};

const MAX_TTL_MS = 10 * 60_000;

/** Share one instance between the finite bridge and its PCM transport. */
export function createVoiceLease(now: () => number = () => performance.now()) {
  let epoch = 0;
  let owner: OutputLease | undefined;
  let cut: LeaseOptions['onCut'];
  let timer: NodeJS.Timeout | undefined;

  function clear() {
    clearTimeout(timer);
    owner = undefined;
    cut = undefined;
  }

  function revoke(reason: string) {
    const previous = owner;
    const notify = cut;
    clear();
    if (previous) notify?.(previous, reason);
    return previous;
  }

  function current() {
    if (owner && now() >= owner.expiresAt) revoke('expired');
    return owner;
  }

  function verify(clientId: string, expectedEpoch: number) {
    const lease = current();
    return lease !== undefined && lease.clientId === clientId && lease.epoch === expectedEpoch;
  }

  function acquire(clientId: string, kind: OutputLease['kind'], opts: LeaseOptions = {}) {
    const ttl = opts.ttlMs ?? (kind === 'stream' ? 30_000 : MAX_TTL_MS);
    if (!clientId || !Number.isFinite(ttl) || ttl <= 0 || current()) return undefined;
    const duration = Math.min(ttl, MAX_TTL_MS);
    owner = Object.freeze({ clientId, epoch: ++epoch, expiresAt: now() + duration, kind });
    cut = opts.onCut;
    const expected = epoch;
    // A timer is a wakeup, not the lease clock. It may fire early (fractional
    // delay, suspended or injected clock). Never cut before the actual deadline.
    function checkDeadline() {
      if (owner?.epoch !== expected) return;
      const remaining = owner.expiresAt - now();
      if (remaining <= 0) revoke('expired');
      else timer = setTimeout(checkDeadline, Math.ceil(remaining)).unref();
    }
    timer = setTimeout(checkDeadline, Math.ceil(duration)).unref();
    return owner;
  }

  function release(clientId: string, expectedEpoch: number) {
    if (!verify(clientId, expectedEpoch)) return false;
    clear();
    return true;
  }

  return { acquire, release, revoke, verify, current };
}

export type VoiceLease = ReturnType<typeof createVoiceLease>;
