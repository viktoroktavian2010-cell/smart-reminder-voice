// Чистый редьюсер: (состояние, команда) -> новое состояние, изменения для БД/outbox и записи журнала.
import type { Block, BusyEvent, Ms, Mode, Settings, Suggestion, Task } from './types.js';
import { MIN, addDays, toLocal, toUtc } from './time.js';
import { makeLog, type ExecutionAction, type ExecutionLog } from './log.js';
import { merge, same, type Stamp } from './merge.js';

export type Kind = 'block' | 'task';
export interface Change { kind?: Kind; id: string; before: any; after: any; }
export interface Entry {
  id: string; label: string; changes: Change[]; hidden: string[];
  logged?: { id: string; action: ExecutionAction; taskId: string; slotAt: Ms };
}
export interface State {
  tasks: Record<string, Task>; blocks: Record<string, Block>;
  dismissed: string[]; undo: Entry[]; redo: Entry[];
}
export const emptyState = (): State => ({ tasks: {}, blocks: {}, dismissed: [], undo: [], redo: [] });
export const UNDO_LIMIT = 50;

export type Command =
  | { type: 'accept'; suggestions: Suggestion[]; pin?: boolean; manual?: boolean }
  | { type: 'move'; id: string; start: Ms }
  | { type: 'pin'; id: string; pinned: boolean }
  | { type: 'remove'; id: string }
  | { type: 'dismiss'; suggestion: Suggestion }
  | { type: 'complete'; taskId: string }
  | { type: 'uncomplete'; taskId: string }
  | { type: 'skip'; taskId: string }
  | { type: 'deleteTask'; taskId: string }
  | { type: 'addTask'; task: Task }
  | { type: 'editTask'; base: Task; patch: Partial<Task>; editedAt: Ms };

export type Result =
  | { ok: true; state: State; changes: Change[]; logs?: ExecutionLog[]; note?: string }
  | { ok: false; error: string };
export interface Ctx {
  now: Ms; events: BusyEvent[]; settings: Settings;
  clientId?: string; newId?: () => string;
  stampOf?: (kind: Kind, id: string) => Stamp | undefined;
}
const newId = (ctx: Ctx) => ctx.newId?.() ?? globalThis.crypto.randomUUID();

const overlaps = (a: { start: Ms; end: Ms }, b: { start: Ms; end: Ms }) => a.start < b.end && b.start < a.end;

function conflict(b: Block, blocks: Record<string, Block>, ctx: Ctx): string | null {
  if (b.start < ctx.now) return 'время уже прошло';
  const ev = ctx.events.find(e => {
    const travel = (e.travelMin ?? 0) * MIN;
    return overlaps(b, { start: e.start - travel, end: e.end + travel });
  });
  if (ev) return `пересечение с событием «${ev.title}»`;
  const other = Object.values(blocks).find(o => o.id !== b.id && overlaps(b, o));
  return other ? `пересечение с «${other.title}»` : null;
}

function write(state: State, changes: Change[], dir: 'before' | 'after'): State {
  const tasks = { ...state.tasks }, blocks = { ...state.blocks };
  for (const c of changes) {
    const map: Record<string, any> = c.kind === 'task' ? tasks : blocks;
    if (c[dir]) map[c.id] = c[dir]; else delete map[c.id];
  }
  return { ...state, tasks, blocks };
}

export function dispatch(state: State, cmd: Command, ctx: Ctx): Result {
  const changes: Change[] = [];
  const hidden: string[] = [];
  const draft = { ...state.blocks };
  const tasks = { ...state.tasks };
  const put = (id: string, after: Block | null) => {
    changes.push({ kind: 'block', id, before: draft[id] ?? null, after });
    if (after) draft[id] = after; else delete draft[id];
  };
  const putTask = (after: Task) => {
    changes.push({ kind: 'task', id: after.id, before: tasks[after.id] ?? null, after });
    tasks[after.id] = after;
  };
  let logged: { action: ExecutionAction; task: Task; slotAt: Ms } | undefined;
  let note: string | undefined;

  if (cmd.type === 'accept') {
    for (const s of cmd.suggestions) {
      const id = `b:${s.taskId}`;
      const t = tasks[s.taskId];
      if (t?.done || t?.deleted) return { ok: false, error: `«${s.title}» уже выполнена или удалена` };
      if (draft[id]) return { ok: false, error: `«${s.title}» уже в расписании` };
      const block: Block = {
        id, taskId: s.taskId, title: t?.title ?? s.title, category: s.category, start: s.start, end: s.end,
        pinned: !!cmd.pin, source: cmd.manual ? 'manual' : 'auto', anchor: 'floating', timeZone: ctx.settings.timeZone,
      };
      const why = conflict(block, draft, ctx);
      if (why) return { ok: false, error: why }; // весь план принимается атомарно
      put(id, block);
    }
  } else if (cmd.type === 'dismiss') {
    const key = `${cmd.suggestion.taskId}@${cmd.suggestion.date}`;
    if (!state.dismissed.includes(key)) hidden.push(key);
  } else if (cmd.type === 'addTask') {
    putTask(cmd.task);
  } else if (cmd.type === 'editTask') {
    const current = tasks[cmd.base.id];
    if (!current || current.deleted) return { ok: false, error: 'задача удалена в другой вкладке' };
    const mine = { updatedAt: cmd.editedAt, clientId: ctx.clientId ?? '' };
    const theirs = ctx.stampOf?.('task', current.id) ?? { updatedAt: 0, clientId: '' };
    const m = merge(cmd.base, current, cmd.patch, mine, theirs);
    if (m.lost.length) note = `Есть более свежее изменение, оставлено оно: ${m.lost.join(', ')}`;
    else if (!same(cmd.base, current)) note = 'Изменения из двух вкладок объединены';
    if (!same(current, m.value)) {
      putTask(m.value);
      const b = draft[`b:${current.id}`];
      if (b && b.title !== m.value.title) put(b.id, { ...b, title: m.value.title });
    }
  } else if (cmd.type === 'complete' || cmd.type === 'uncomplete' || cmd.type === 'skip' || cmd.type === 'deleteTask') {
    const t = tasks[cmd.taskId];
    if (!t || t.deleted) return { ok: false, error: 'задача уже удалена' };
    const b = draft[`b:${t.id}`];
    if (cmd.type === 'uncomplete') {
      if (!t.done) return { ok: false, error: 'задача уже возвращена' };
      putTask({ ...t, done: false });
      logged = { action: 'restored', task: t, slotAt: ctx.now };
    } else {
      if (t.done && cmd.type !== 'deleteTask') return { ok: false, error: 'задача уже выполнена' };
      if (b?.pinned && cmd.type !== 'complete') return { ok: false, error: 'задача закреплена, сначала открепите' };
      if (cmd.type === 'complete') putTask({ ...t, done: true });
      else if (cmd.type === 'deleteTask') putTask({ ...t, deleted: true });
      else {
        const tomorrow = addDays(toLocal(b?.start ?? ctx.now, ctx.settings.timeZone).date, 1);
        putTask({ ...t, notBefore: toUtc(tomorrow, 0, ctx.settings.timeZone), rescheduleCount: t.rescheduleCount + 1 });
      }
      if (b) put(b.id, null);
      const action = cmd.type === 'complete' ? 'completed' : cmd.type === 'skip' ? 'skipped' : 'deleted';
      logged = { action, task: t, slotAt: action === 'skipped' && b ? b.start : ctx.now };
    }
  } else {
    const b = draft[cmd.id];
    if (!b) return { ok: false, error: 'блок уже убран' };
    if (cmd.type === 'pin') put(b.id, { ...b, pinned: cmd.pinned });
    else if (b.pinned) return { ok: false, error: 'задача закреплена, сначала открепите' };
    else if (cmd.type === 'remove') put(b.id, null);
    else {
      const moved: Block = { ...b, start: cmd.start, end: cmd.start + (b.end - b.start), source: 'manual', timeZone: ctx.settings.timeZone };
      const why = conflict(moved, draft, ctx);
      if (why) return { ok: false, error: why };
      put(b.id, moved);
      // Перенос принятого слота = «отложено».
      const t = tasks[b.taskId];
      if (t) {
        putTask({ ...t, rescheduleCount: t.rescheduleCount + 1 });
        logged = { action: 'snoozed', task: t, slotAt: b.start };
      }
    }
  }
  if (!changes.length && !hidden.length) return { ok: true, state, changes, note };

  const logs = logged ? [makeLog(newId(ctx), logged.task, logged.action, ctx.now, logged.slotAt, ctx.settings.timeZone)] : [];
  // «Вернуть» отменяет последнюю запись о выполнении в профиле.
  if (cmd.type === 'uncomplete') {
    const done = [...state.undo].reverse().find(e => e.logged?.action === 'completed' && e.logged.taskId === cmd.taskId);
    if (done) logs[0].reverts = done.logged!.id;
  }
  const entry: Entry = {
    id: newId(ctx), label: cmd.type, changes, hidden,
    ...(logs[0] ? { logged: { id: logs[0].id, action: logs[0].action, taskId: logs[0].taskId, slotAt: logs[0].slotAt } } : {}),
  };
  return {
    ok: true, changes, logs, note,
    state: {
      tasks, blocks: draft, dismissed: [...state.dismissed, ...hidden],
      undo: [...state.undo, entry].slice(-UNDO_LIMIT), redo: [],
    },
  };
}

function travel(state: State, ctx: Ctx, from: 'undo' | 'redo', expectId?: string): Result {
  const entry = state[from][state[from].length - 1];
  if (!entry) return { ok: false, error: 'нечего отменять' };
  if (expectId && entry.id !== expectId) return { ok: false, error: 'история изменилась в другой вкладке' };
  const dir = from === 'undo' ? 'before' : 'after';
  const expect = from === 'undo' ? 'after' : 'before';
  // Запись изменили позже: не затираем, а убираем устаревший шаг, чтобы он не блокировал историю.
  for (const c of entry.changes) {
    const current = (c.kind === 'task' ? state.tasks : state.blocks)[c.id] ?? null;
    if (!same(current, c[expect])) {
      return {
        ok: true, changes: [], note: 'Шаг пропущен: эти данные уже изменены позже',
        state: { ...state, [from]: state[from].slice(0, -1) },
      };
    }
  }
  const next = write(state, entry.changes, dir);
  for (const c of entry.changes) {
    const v = c[dir], other = c[expect];
    if (c.kind !== 'task' && v && (!other || v.start !== other.start) && v.start >= ctx.now) {
      const why = conflict(v, next.blocks, ctx);
      if (why) return { ok: false, error: why };
    }
  }
  const logs: ExecutionLog[] = [];
  let logged = entry.logged;
  const task = logged && (next.tasks[logged.taskId] ?? state.tasks[logged.taskId]);
  if (logged && task) {
    const action = from === 'undo' ? 'restored' : logged.action;
    const log = makeLog(newId(ctx), task, action, ctx.now, logged.slotAt, ctx.settings.timeZone,
      from === 'undo' ? logged.id : undefined);
    logs.push(log);
    if (from === 'redo') logged = { ...logged, id: log.id };
  }
  const to = from === 'undo' ? 'redo' : 'undo';
  const dismissed = from === 'undo'
    ? state.dismissed.filter(k => !entry.hidden.includes(k))
    : [...state.dismissed, ...entry.hidden];
  return {
    ok: true, logs,
    changes: entry.changes.map(c => ({ kind: c.kind, id: c.id, before: c[expect], after: c[dir] })),
    state: { ...next, dismissed, [from]: state[from].slice(0, -1), [to]: [...state[to], { ...entry, logged }] },
  };
}
export const undo = (s: State, ctx: Ctx, expectId?: string) => travel(s, ctx, 'undo', expectId);
export const redo = (s: State, ctx: Ctx, expectId?: string) => travel(s, ctx, 'redo', expectId);

/** Что применить без участия пользователя в зависимости от режима. */
export function autoPick(mode: Mode, suggestions: Suggestion[], threshold: number): Suggestion[] {
  if (mode === 'auto') return suggestions;
  return mode === 'semi' ? suggestions.filter(s => s.score >= threshold) : [];
}

/** Смена зоны: floating сохраняет настенное время, fixed — момент. Конфликты возвращаются пользователю. */
export function changeTimeZone(state: State, tz: string, ctx: Ctx) {
  const changes: Change[] = [];
  for (const b of Object.values(state.blocks)) {
    if (b.anchor !== 'floating' || b.timeZone === tz || b.start <= ctx.now) continue;
    const l = toLocal(b.start, b.timeZone);
    const start = toUtc(l.date, l.minutes, tz);
    changes.push({ id: b.id, before: b, after: { ...b, start, end: start + b.end - b.start, timeZone: tz } });
  }
  const { blocks } = write(state, changes, 'after');
  const conflicts = changes.map(c => c.id).filter(id => conflict(blocks[id], blocks, ctx));
  // Старые записи undo ссылаются на прежнюю зону — очищаем историю.
  return { state: { ...state, blocks, undo: [], redo: [] } as State, changes, conflicts };
}

/** Новые события календаря могли наехать на уже принятые слоты: показать пользователю, не двигать молча. */
export function findConflicts(state: State, ctx: Ctx) {
  return Object.values(state.blocks)
    .filter(b => b.end > ctx.now)
    .map(b => ({ id: b.id, why: conflict(b, state.blocks, { ...ctx, now: 0 }) }))
    .filter(c => c.why !== null);
}
