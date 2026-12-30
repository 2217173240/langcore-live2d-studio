import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const defaultLimits = {
  permanentMemoryUnits: 100, notesPerTask: 8, unitsPerNote: 1000, maxTasks: 64, maxAppliedUpdates: 512,
};
export const DEFAULT_MEMORY_LIMITS = Object.freeze(defaultLimits);

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
export function countMemoryUnits(text: string): number {
  let chars = 0;
  const words = text.trim().replace(cjk, () => { chars++; return ' '; }).match(/[^\s\p{P}]+/gu);
  return (words?.length ?? 0) + Math.ceil(chars / 2);
}

const statuses = ['queued', 'active', 'paused', 'completed', 'failed', 'cancelled'] as const;
export type CompanionTaskStatus = typeof statuses[number];
type MemoryText = { text: string; units: number; updatedAt: number };
export type CompanionTaskNote = MemoryText & { slot: number };
export type CompanionTaskRecord = {
  taskId: string; externalId: string | null; title: string; voiceAlias: string | null;
  status: CompanionTaskStatus; revision: number; updatedAt: number; notes: CompanionTaskNote[];
};
export type CompanionMemorySnapshot = {
  ok: true; revision: number; writerEpoch: string;
  limits: Pick<typeof DEFAULT_MEMORY_LIMITS, 'permanentMemoryUnits' | 'notesPerTask' | 'unitsPerNote'>;
  permanentMemory: MemoryText; tasks: CompanionTaskRecord[];
};
type State = Omit<CompanionMemorySnapshot, 'ok' | 'limits'> & { nextTaskId: number; appliedUpdateIds: string[] };
type Update = { baseRevision?: number; updateId?: string };
type TaskKey = { taskId?: string; externalId?: string };
type Failure = { ok: false; status: number; error: string; [key: string]: unknown };
type Success = { ok: true; status: 200; snapshot: CompanionMemorySnapshot; replayed?: true;
  pausedCount?: number; removedTasks?: number; preservedActiveTasks?: number };
const failure = (status: number, error: string, details = {}): Failure => ({ ok: false, status, error, ...details });
const live = (task: CompanionTaskRecord) => ['queued', 'active', 'paused'].includes(task.status);
const validId = (id: unknown): id is string => typeof id === 'string' && !!id.trim();
const validNumber = (n: number) => Number.isSafeInteger(n) && n >= 0;

function findTask(state: State, { taskId, externalId }: TaskKey) {
  return state.tasks.find(t => t.taskId === taskId) ??
    state.tasks.find(t => live(t) && t.externalId !== null && t.externalId === (externalId ?? taskId));
}

// 只从磁盘恢复声明过的字段，重新核算预算，损坏的存档原样保留。
function restore(raw: State, limits: typeof DEFAULT_MEMORY_LIMITS): State {
  function check(ok: boolean) {
    if (!ok) throw new Error('INVALID_MEMORY_FILE');
  }
  function readText({ text, updatedAt }: MemoryText, limit: number) {
    const units = countMemoryUnits(text);
    check(units <= limit && Number.isFinite(updatedAt));
    return { text, units, updatedAt };
  }
  check(validNumber(raw.revision) && validNumber(raw.nextTaskId) && raw.nextTaskId > 0 &&
    Array.isArray(raw.appliedUpdateIds) && raw.appliedUpdateIds.every(validId) &&
    Array.isArray(raw.tasks) && raw.tasks.length <= limits.maxTasks);
  const tasks = raw.tasks.map(({ taskId, externalId, title, voiceAlias, status, revision, updatedAt, notes }) => {
    check(validNumber(Number(taskId)) && Number(taskId) > 0 && String(Number(taskId)) === taskId &&
      Number(taskId) < raw.nextTaskId && (externalId === null || validId(externalId)) && validId(title) &&
      (voiceAlias === null || typeof voiceAlias === 'string') && statuses.includes(status) &&
      validNumber(revision) && revision <= raw.revision && Number.isFinite(updatedAt) && Array.isArray(notes) &&
      new Set(notes.map(n => n.slot)).size === notes.length);
    return { taskId, externalId, title, voiceAlias, status, revision, updatedAt, notes: notes.map(note => {
      check(validNumber(note.slot) && note.slot >= 1 && note.slot <= limits.notesPerTask && validId(note.text));
      return { slot: note.slot, ...readText(note, limits.unitsPerNote) };
    }) };
  }).sort((a, b) => Number(a.taskId) - Number(b.taskId));
  check(new Set(tasks.map(t => t.taskId)).size === tasks.length);
  return { writerEpoch: raw.writerEpoch, revision: raw.revision, nextTaskId: raw.nextTaskId, tasks,
    permanentMemory: readText(raw.permanentMemory, limits.permanentMemoryUnits),
    appliedUpdateIds: raw.appliedUpdateIds.slice(-limits.maxAppliedUpdates) };
}

// 串行化跨进程的认领、校验和替换，避免在校验与 rename 之间被旧进程覆盖。
function withWriterLock<T>(file: string, write: () => T): T {
  const lock = file + '.lock';
  // 先写入唯一的持有者标记再原子认领非空目录。崩溃后只回收已退出进程的标记。
  const marker = process.pid + '.' + randomUUID();
  const claim = lock + '.' + marker;
  mkdirSync(claim, { mode: 0o700 });
  try {
    writeFileSync(join(claim, marker), '', { mode: 0o600 });
    if (existsSync(lock)) {
      const [previous] = readdirSync(lock);
      if (previous && /^[1-9]\d*\.[\da-f-]+$/.test(previous)) {
        try { process.kill(Number(previous.split('.')[0]), 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          rmSync(join(lock, previous));
          rmdirSync(lock);
        }
      }
    }
    renameSync(claim, lock);
    try { return write(); }
    finally { renameSync(lock, claim); }
  } finally {
    rmSync(join(claim, marker), { force: true });
    rmdirSync(claim);
  }
}
function persist(file: string, state: State) {
  const tmp = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

export function createCompanionMemoryStore(options: {
  filePath?: string | null; limits?: Partial<typeof DEFAULT_MEMORY_LIMITS>; writerEpoch?: string; now?: () => number;
} = {}) {
  const { filePath, writerEpoch = randomUUID(), now = Date.now } = options;
  const limits = { ...DEFAULT_MEMORY_LIMITS, ...options.limits };
  if (Object.values(limits).some(n => !validNumber(n) || n < 1) || !validId(writerEpoch)) {
    throw new RangeError('INVALID_MEMORY_OPTIONS');
  }
  const { permanentMemoryUnits, notesPerTask, unitsPerNote } = limits;
  let state: State = { writerEpoch, revision: 0, nextTaskId: 1, appliedUpdateIds: [],
    permanentMemory: { text: '', units: 0, updatedAt: 0 }, tasks: [] };
  if (filePath != null) {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    withWriterLock(filePath, () => {
      if (existsSync(filePath)) state = { ...restore(JSON.parse(readFileSync(filePath, 'utf8')), limits), writerEpoch };
      persist(filePath, state);
    });
  }

  function getSnapshot(): CompanionMemorySnapshot {
    const { revision, permanentMemory, tasks } = state;
    return structuredClone({ ok: true, revision, writerEpoch,
      limits: { permanentMemoryUnits, notesPerTask, unitsPerNote }, permanentMemory, tasks });
  }

  // 将变更应用到副本，只有落盘成功后才对读者可见。
  function update({ updateId, baseRevision }: Update,
    edit: (draft: State, at: number) => Failure | { pausedCount?: number; removedTasks?: number; preservedActiveTasks?: number } | void,
  ): Success | Failure {
    const { revision } = state;
    if (updateId !== undefined && !validId(updateId)) return failure(422, 'INVALID_UPDATE_ID');
    if (updateId && state.appliedUpdateIds.includes(updateId)) {
      return { ok: true, status: 200, replayed: true, snapshot: getSnapshot() };
    }
    if (baseRevision !== undefined && baseRevision !== revision) return failure(409, 'REVISION_CONFLICT', { revision });
    if (!Number.isSafeInteger(revision + 1)) return failure(409, 'REVISION_EXHAUSTED', { revision });
    const draft = structuredClone(state);
    draft.revision++;
    const result = edit(draft, now());
    if (result && 'ok' in result) return result;
    if (result?.pausedCount === 0) return { ok: true, status: 200, ...result, snapshot: getSnapshot() };
    if (updateId) {
      draft.appliedUpdateIds.push(updateId);
      if (draft.appliedUpdateIds.length > limits.maxAppliedUpdates) draft.appliedUpdateIds.shift();
    }
    if (filePath != null) {
      try {
        const conflict = withWriterLock(filePath, () => {
          const disk = JSON.parse(readFileSync(filePath, 'utf8'));
          if (disk.writerEpoch !== writerEpoch) return failure(409, 'WRITER_FENCED', { revision });
          if (disk.revision !== revision) return failure(409, 'REVISION_CONFLICT', { revision });
          persist(filePath, draft);
        });
        if (conflict) return conflict;
      } catch { return failure(503, 'MEMORY_WRITE_FAILED'); }
    }
    state = draft;
    return { ok: true, status: 200, ...result, snapshot: getSnapshot() };
  }

  function setPermanent(input: Update & { text: string }) {
    return update(input, (draft, updatedAt) => {
      if (typeof input.text !== 'string') return failure(422, 'INVALID_MEMORY_TEXT');
      const text = input.text.trim(), units = countMemoryUnits(text);
      if (units > permanentMemoryUnits) return failure(422, 'MEMORY_BUDGET_EXCEEDED', { used: units, limit: permanentMemoryUnits });
      draft.permanentMemory = { text, units, updatedAt };
    });
  }
  function upsertTask(input: Update & TaskKey & { title: string; voiceAlias?: string; status?: CompanionTaskStatus }) {
    return update(input, (draft, updatedAt) => {
      const { title, externalId, voiceAlias, status, taskId } = input;
      if (!validId(title) || (externalId !== undefined && !validId(externalId)) ||
          (taskId !== undefined && !validId(taskId)) || (voiceAlias !== undefined && typeof voiceAlias !== 'string') ||
          (status !== undefined && !statuses.includes(status))) return failure(422, 'INVALID_TASK');
      const task = findTask(draft, input);
      const fields = { title: title.trim(), voiceAlias: voiceAlias ?? task?.voiceAlias ?? null,
        externalId: externalId ?? task?.externalId ?? null, status: status ?? task?.status ?? 'active',
        revision: draft.revision, updatedAt };
      if (task) {
        if (!live(task)) return failure(409, 'TASK_NOT_WRITABLE', { taskId: task.taskId });
        Object.assign(task, fields);
        return;
      }
      if (draft.tasks.length >= limits.maxTasks) {
        const oldest = draft.tasks.filter(t => !live(t)).sort((a, b) => a.revision - b.revision)[0];
        if (!oldest) return failure(409, 'TASK_LIMIT_REACHED');
        draft.tasks.splice(draft.tasks.indexOf(oldest), 1);
      }
      if (!Number.isSafeInteger(draft.nextTaskId + 1)) return failure(409, 'TASK_ID_EXHAUSTED');
      draft.tasks.push({ taskId: String(draft.nextTaskId++), notes: [], ...fields });
    });
  }
  function setTaskStatus(input: Update & TaskKey & { status: CompanionTaskStatus; from?: CompanionTaskStatus }) {
    return update(input, (draft, updatedAt) => {
      const task = findTask(draft, input);
      if (!task) return failure(404, 'TASK_NOT_FOUND');
      if (!statuses.includes(input.status)) return failure(422, 'INVALID_TASK_STATUS');
      if (!live(task)) return failure(409, 'TASK_NOT_WRITABLE', { taskId: task.taskId });
      if (input.from && task.status !== input.from) return failure(409, 'TASK_STATUS_CONFLICT', { taskStatus: task.status });
      Object.assign(task, { status: input.status, revision: draft.revision, updatedAt });
    });
  }
  function dismissTask(input: Update & { taskId: string }) {
    return setTaskStatus({ ...input, status: 'cancelled' });
  }
  function pauseActiveTasks(input: Update = {}) {
    return update(input, (draft, updatedAt) => {
      let pausedCount = 0;
      for (const task of draft.tasks) {
        if (task.status !== 'active') continue;
        Object.assign(task, { status: 'paused', revision: draft.revision, updatedAt });
        pausedCount++;
      }
      return { pausedCount };
    });
  }
  function setTaskNote(input: Update & { taskId: string; slot: number; text: string | null }) {
    return update(input, (draft, updatedAt) => {
      const { taskId, slot } = input;
      const task = findTask(draft, { taskId });
      if (!task || !live(task)) return failure(409, 'TASK_NOT_WRITABLE', { taskId });
      if (!Number.isSafeInteger(slot) || slot < 1 || slot > notesPerTask) return failure(422, 'INVALID_NOTE_SLOT');
      if (input.text !== null && typeof input.text !== 'string') return failure(422, 'INVALID_MEMORY_TEXT');
      const text = input.text?.trim() ?? '';
      if (!text) task.notes = task.notes.filter(n => n.slot !== slot);
      else {
        if (task.notes.some(n => n.slot === slot)) return failure(409, 'NOTE_SLOT_OCCUPIED',
          { taskId: task.taskId, slot, detail: 'Clear this note slot before writing new content.' });
        const units = countMemoryUnits(text);
        if (units > unitsPerNote) return failure(422, 'MEMORY_BUDGET_EXCEEDED', { used: units, limit: unitsPerNote });
        task.notes.push({ slot, text, units, updatedAt });
        task.notes.sort((a, b) => a.slot - b.slot);
      }
      Object.assign(task, { revision: draft.revision, updatedAt });
    });
  }
  function resetMemory(input: Update & { includePermanent?: boolean } = {}) {
    return update(input, (draft, updatedAt) => {
      if (input.includePermanent !== undefined && typeof input.includePermanent !== 'boolean') {
        return failure(422, 'INVALID_INCLUDE_PERMANENT');
      }
      draft.tasks = draft.tasks.filter(live);
      if (input.includePermanent !== false) draft.permanentMemory = { text: '', units: 0, updatedAt };
      return { removedTasks: state.tasks.length - draft.tasks.length, preservedActiveTasks: draft.tasks.length };
    });
  }
  function peek({ taskId }: { taskId?: string } = {}) {
    const { revision, permanentMemory } = state;
    const task = taskId ? findTask(state, { taskId }) : undefined;
    if (taskId && !task) return failure(404, 'TASK_NOT_FOUND');
    return structuredClone({ ok: true as const, revision, permanentMemory, tasks: task ? [task] : state.tasks.filter(live) });
  }
  function buildPromptContext({ maxChars = 15_000 }: { maxChars?: number } = {}) {
    if (!validNumber(maxChars)) throw new RangeError('INVALID_PROMPT_BUDGET');
    const priority = ['active', 'paused', 'queued'];
    const tasks = state.tasks.filter(live).sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
    const totalNotes = tasks.reduce((n, t) => n + t.notes.length, 0);
    const permanent = xml(state.permanentMemory.text);
    const disclosure = (tasks: number, notes: number) =>
      '<memory_truncated omitted_tasks="' + tasks + '" omitted_notes="' + notes +
      '" hint="Call task_peek(task_id) to read omitted items."/>';

    // 先尝试完整上下文。只有发生省略时才为披露预留空间，避免挤掉刚好能放下的笔记。
    function pack(reserve: number) {
      const sections: string[] = [];
      let remaining = maxChars - reserve, omittedNotes = totalNotes;
      const size = (s: string) => [...s].length;
      if (permanent) {
        const full = '<permanent_memory>' + permanent + '</permanent_memory>';
        const section = size(full) <= remaining ? full : shortenedPermanent(permanent, remaining);
        sections.push(section);
        remaining -= size(section);
      }
      function addGroup<T>(open: string, close: string, entries: T[], format: (entry: T) => string) {
        const lines: string[] = [];
        const overhead = size(open + '\n' + close) + Number(sections.length > 0);
        const included = entries.filter(entry => {
          if (remaining <= 0) return false;
          const line = format(entry);
          const cost = (lines.length ? 0 : overhead) + 1 + size(line);
          if (cost > remaining) return false;
          remaining -= cost;
          lines.push(line);
          return true;
        });
        if (lines.length) sections.push([open, ...lines, close].join('\n'));
        return included;
      }
      const indexed = addGroup('<tasks>', '</tasks>', tasks, task =>
        '- #' + task.taskId + ' [' + task.status + '] ' + xml(task.title));
      for (const task of indexed) {
        const notes = addGroup('<task_notes task_id="' + task.taskId + '">', '</task_notes>', task.notes,
          note => '[' + note.slot + '] ' + xml(note.text));
        omittedNotes -= notes.length;
      }
      return { sections, omittedTasks: tasks.length - indexed.length, omittedNotes };
    }
    let result = pack(0);
    if (result.omittedTasks || result.omittedNotes) {
      const tag = disclosure(tasks.length, totalNotes);
      if (maxChars < tag.length) throw new RangeError('PROMPT_DISCLOSURE_DOES_NOT_FIT');
      result = pack(tag.length + 1);
      result.sections.push(disclosure(result.omittedTasks, result.omittedNotes));
    }
    return result.sections.join('\n');
  }
  return { getSnapshot, get revision() { return state.revision; }, setPermanent, upsertTask, setTaskStatus, pauseActiveTasks, setTaskNote,
    dismissTask, peek, resetMemory, buildPromptContext };
}

function xml(text: string) {
  return text.replace(/[\u0000-\u001f]+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function shortenedPermanent(escaped: string, budget: number) {
  const tokens = escaped.match(/&(?:amp|lt|gt);|./gsu) ?? [];
  const wrap = (count: number, prefix: string) => '<permanent_memory truncated="true" omitted_chars="' +
    count + '" hint="Call task_peek() to read full memory.">' + prefix + '</permanent_memory>';
  let remaining = budget - wrap(tokens.length, '').length;
  if (remaining < 0) throw new RangeError('PROMPT_DISCLOSURE_DOES_NOT_FIT');
  let used = 0;
  for (const token of tokens) {
    remaining -= [...token].length;
    if (remaining < 0) break;
    used++;
  }
  return wrap(tokens.length - used, tokens.slice(0, used).join(''));
}

export type CompanionMemoryStore = ReturnType<typeof createCompanionMemoryStore>;
