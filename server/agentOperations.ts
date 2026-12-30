import { createHash, randomUUID } from 'node:crypto';
import type { AgentCommandOptions, AgentOperationReceipt, AgentTarget } from '../src/types/agentDriver.ts';

type Recipient = AgentOperationReceipt['recipients'][number];
type Entry = {
  receipt: AgentOperationReceipt;
  principal: string;
  key?: string;
  digest?: string;
  deliveries: Map<string, Recipient>;
};
type Command = AgentCommandOptions & { target: AgentTarget; requestId?: string };
type Kind = 'perform' | 'state' | 'interrupt';
type Target = { clientId: string; role: 'studio' | 'pet' };

const RETENTION_MS = 10 * 60_000;
const TERMINAL_LIMIT = 256;

function fingerprint(kind: Kind, command: Command) {
  // Transport sequence and caller correlation may change on a retry.
  const { idempotencyKey, producerId, seq, requestId, ...body } = command;
  const normalized = JSON.stringify([kind, body], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return createHash('sha256').update(normalized).digest('hex');
}

export function createAgentOperations(now: () => number = () => performance.now()) {
  const entries = new Map<string, Entry>();
  const keys = new Map<string, Entry>();
  const terminal = new Map<string, number>();
  const deliveries = new Map<string, Entry>();
  const sequences = new Map<string, { last: number; cancelThrough: number }>();
  const stoppedAt = new Map<string, number>();
  let arrival = 0;

  function prune() {
    const time = now();
    for (const [id, expiry] of terminal) {
      if (expiry > time && terminal.size <= TERMINAL_LIMIT) break;
      const entry = entries.get(id);
      if (entry?.key) keys.delete(entry.key);
      entries.delete(id);
      terminal.delete(id);
    }
  }

  function getOperation(operationId: string, principal?: string) {
    prune();
    const entry = entries.get(operationId);
    if (!entry || (principal !== undefined && entry.principal !== principal)) return undefined;
    return structuredClone(entry.receipt);
  }

  function finish(operationId: string) {
    const entry = entries.get(operationId);
    if (!entry || terminal.has(operationId)) return;
    for (const id of entry.deliveries.keys()) deliveries.delete(id);
    entry.deliveries.clear();
    terminal.set(operationId, now() + RETENTION_MS);
    prune();
  }

  function update(playbackId: string, patch: Partial<Omit<Recipient, 'clientId'>>) {
    const recipient = deliveries.get(playbackId)?.deliveries.get(playbackId);
    if (!recipient) return;
    if (patch.recording && (recipient.recording === 'pending' || recipient.recording === 'uploading')) {
      recipient.recording = patch.recording;
      if (patch.outputPath && patch.recording === 'exported') recipient.outputPath = patch.outputPath;
    }
    if (patch.audio && (recipient.audio === 'pending' || recipient.audio === 'playing')) recipient.audio = patch.audio;
    if (patch.reason) recipient.reason = patch.reason;
    if (patch.status && (recipient.status === 'sent' || recipient.status === 'queued' || recipient.status === 'started')) {
      if (recipient.status !== 'started' || patch.status !== 'queued') recipient.status = patch.status;
    }
  }

  function reportMirror(playbackId: string, clientId: string, requestId: string | undefined, status: Recipient['status']) {
    const entry = deliveries.get(playbackId);
    if (entry && entry.receipt.requestId === requestId && entry.deliveries.get(playbackId)?.clientId === clientId) {
      update(playbackId, { status });
    }
  }

  // Prepare after the body has arrived. Commit only after all admission checks,
  // synchronously with dispatch. Retries retain their first resolved recipients.
  function prepare(principal: string, kind: Kind, command: Command, targets: Target[], ticket: number) {
    prune();
    const key = command.idempotencyKey && JSON.stringify([principal, command.idempotencyKey]);
    const digest = key ? fingerprint(kind, command) : undefined;
    const existing = key && keys.get(key);
    if (existing) {
      if (existing.digest !== digest) return { error: 'IDEMPOTENCY_CONFLICT' } as const;
      return { replay: structuredClone(existing.receipt) } as const;
    }

    const stop = kind === 'interrupt' && !command.operationId;
    const scope = command.scope ?? 'all';
    const tracks = stop ? (scope === 'all' ? ['performance', 'gesture', 'speech'] : [scope])
      : [command.track ?? 'performance'];
    if (kind === 'perform' && 'speech' in command && command.speech) tracks.push('speech');
    const addresses = new Set<string>(command.target === 'all' ? ['studio', 'pet', 'primary'] : [command.target]);
    for (const target of targets) {
      addresses.add(target.clientId);
      if (!stop) addresses.add(target.role);
    }
    const fences: string[] = [];
    const stamps: string[] = [];
    if (!command.operationId || kind !== 'interrupt') {
      for (const address of addresses) {
        for (const track of tracks) {
          const fence = address + '/' + track;
          fences.push(fence);
          if (!stop && (stoppedAt.get(fence) ?? 0) > ticket) return { error: 'SUPERSEDED_BY_STOP' } as const;
          if (command.seq === undefined) continue;
          const stamp = JSON.stringify([principal, command.producerId, fence]);
          const previous = sequences.get(stamp);
          if (previous && command.seq <= previous.cancelThrough) return { error: 'SUPERSEDED_BY_STOP' } as const;
          if (previous && command.seq <= previous.last) return { error: 'STALE_SEQUENCE' } as const;
          stamps.push(stamp);
        }
      }
    }

    function commit(requestId: string) {
      if (stop) for (const fence of fences) stoppedAt.set(fence, Math.max(ticket, stoppedAt.get(fence) ?? 0));
      for (const stamp of stamps) {
        const last = command.seq!;
        sequences.set(stamp, { last, cancelThrough: stop ? last : sequences.get(stamp)?.cancelThrough ?? -1 });
      }
      const operationId = randomUUID();
      const receipt: AgentOperationReceipt = { operationId, requestId, recipients: [] };
      const entry: Entry = { principal, key, digest, receipt, deliveries: new Map() };
      entries.set(operationId, entry);
      if (key) keys.set(key, entry);
      function deliver({ clientId, status, audio, recording }: Recipient, playbackId?: string) {
        const recipient: Recipient = { clientId, status };
        if (audio) recipient.audio = audio;
        if (recording) recipient.recording = recording;
        receipt.recipients.push(recipient);
        if (playbackId) {
          entry.deliveries.set(playbackId, recipient);
          deliveries.set(playbackId, entry);
        }
      }
      return { operationId, deliver };
    }
    return { commit } as const;
  }

  return { begin: () => ++arrival, prepare, getOperation, update, reportMirror, finish };
}
