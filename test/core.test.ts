import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS, type Block, type BusyEvent, type Task } from '../src/types.js';
import { MIN, toLocal, toUtc } from '../src/time.js';
import { detectWindows } from '../src/windows.js';
import { buildProfile, type HistoryEvent } from '../src/profile.js';
import { plan } from '../src/planner.js';
import { autoPick, changeTimeZone, dispatch, emptyState, findConflicts, redo, undo, type State } from '../src/store.js';
import { reconcile, type Alarm } from '../src/notifications.js';
import { commit, load } from '../src/repo.js';

const TZ = 'Europe/Kyiv';
const S = DEFAULT_SETTINGS;
const at = (d: string, h: number, m = 0, tz = TZ) => toUtc(d, h * 60 + m, tz);
const NOW = at('2026-12-29', 8, 17); // вторник
const profile = buildProfile([], NOW);
const task = (id: string, o: Partial<Task> = {}): Task =>
  ({ id, title: id, category: 'work', durationMin: 30, priority: 2, energy: 'medium', rescheduleCount: 0, ...o });
const events: BusyEvent[] = [
  { id: 'e1', title: 'Стендап', start: at('2026-12-29', 10), end: at('2026-12-29', 10, 30) },
  { id: 'e2', title: 'Врач', start: at('2026-12-29', 14), end: at('2026-12-29', 15), travelMin: 20 },
];
const run = (tasks: Task[], extra: Partial<Parameters<typeof plan>[0]> = {}) =>
  plan({ now: NOW, tasks, events, blocks: [], settings: S, profile, ...extra });
const ctx = { now: NOW, events, settings: S };
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const clash = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
const accepted = (tasks: Task[]) => ok(dispatch(emptyState(), { type: 'accept', suggestions: run(tasks).suggestions }, ctx));

test('окна учитывают буфер, дорогу и текущее время', () => {
  const { windows } = detectWindows(NOW, events, [], S);
  const today = windows.filter(w => w.date === '2026-12-29')
    .map(w => [toLocal(w.start, TZ).minutes, toLocal(w.end, TZ).minutes]);
  assert.deepEqual(today, [[540, 590], [640, 810], [930, 1140]]);
});

test('пересекающиеся события не порождают ложных окон', () => {
  const ev = [[9, 13], [11, 12], [12, 19]].map(([a, b], i) =>
    ({ id: `${i}`, title: 'x', start: at('2026-12-29', a), end: at('2026-12-29', b) }));
  assert.equal(detectWindows(NOW, ev, [], { ...S, horizonDays: 1 }).windows.length, 0);
});

test('смена через полночь видна и после 00:00', () => {
  const s = { ...S, workStartMin: 20 * 60, workEndMin: 2 * 60, quietStartMin: 3 * 60, quietEndMin: 10 * 60, horizonDays: 1 };
  const w = detectWindows(at('2026-12-30', 0, 30), [], [], s).windows[0];
  assert.equal(w.date, '2026-12-29');
  assert.equal(w.minutes, 90);
});

test('выходные пропускаются; праздники задаются как события', () => {
  const dates = detectWindows(at('2027-01-01', 8), [], [], S).windows.map(w => w.date);
  assert.deepEqual(dates, ['2027-01-01']);
});

test('DST: пропущенный и повторяющийся час', () => {
  assert.equal(toLocal(at('2027-03-28', 3, 30), TZ).minutes, 4 * 60 + 30);
  assert.equal(new Date(at('2027-10-31', 3, 30)).toISOString(), '2027-10-31T00:30:00.000Z');
});

test('план без наложений, с резервом и дневным лимитом', () => {
  const p = run(Array.from({ length: 40 }, (_, i) => task(`t${i}`, { durationMin: 45 })));
  for (const a of p.suggestions) {
    assert.ok(!events.some(e => clash(a, e)));
    assert.ok(!p.suggestions.some(b => a !== b && clash(a, b)));
  }
  for (const d of p.days) {
    const mine = p.suggestions.filter(x => x.date === d.date);
    assert.ok(mine.length <= S.maxAutoPerDay);
    const used = mine.reduce((n, x) => n + (x.end - x.start) / MIN, 0);
    assert.ok(used <= d.capacityMin);
  }
  assert.ok(p.unscheduled.length > 0);
});

test('дедлайн соблюдается, пустой бэклог безопасен', () => {
  const deadline = at('2026-12-29', 12);
  const p = run([task('d', { deadline }), task('x', { priority: 4 })]);
  assert.ok(p.suggestions.find(s => s.taskId === 'd')!.end <= deadline);
  assert.deepEqual(run([]).suggestions, []);
  const impossible = run([task('long', { durationMin: 500, deadline })]);
  assert.equal(impossible.unscheduled[0].why, 'не помещается до дедлайна');
});

test('профиль: история смещает пик', () => {
  const history: HistoryEvent[] = [];
  for (let i = 1; i <= 20; i++) {
    const day = new Date(NOW - i * 864e5).toISOString().slice(0, 10);
    history.push({ at: at(day, 16), outcome: 'done', category: 'work', energy: 'high', timeZone: TZ });
    history.push({ at: at(day, 9), outcome: 'skipped', category: 'work', energy: 'high', timeZone: TZ });
  }
  const p = buildProfile(history, NOW);
  assert.ok(p.strength(2, 16, 'high', 'work') > p.strength(2, 9, 'high', 'work'));
});

test('закреплённое не двигается, конфликт отклоняется', () => {
  let st = accepted([task('a')]).state;
  st = ok(dispatch(st, { type: 'pin', id: 'b:a', pinned: true }, ctx)).state;
  assert.equal(dispatch(st, { type: 'move', id: 'b:a', start: at('2026-12-29', 17) }, ctx).ok, false);
  st = ok(dispatch(st, { type: 'pin', id: 'b:a', pinned: false }, ctx)).state;
  assert.equal(dispatch(st, { type: 'move', id: 'b:a', start: at('2026-12-29', 14) }, ctx).ok, false);
  assert.equal(run([task('a')], { blocks: Object.values(st.blocks) }).suggestions.length, 0);
});

test('Undo/Redo на 12 шагов и защита от устаревшей отмены', () => {
  let st: State = accepted([task('a')]).state;
  const original = st.blocks['b:a'];
  for (let i = 0; i < 11; i++)
    st = ok(dispatch(st, { type: 'move', id: 'b:a', start: at('2026-12-30', 9 + (i % 8)) }, ctx)).state;
  const last = st.blocks['b:a'];
  for (let i = 0; i < 11; i++) st = ok(undo(st, ctx)).state;
  assert.deepEqual(st.blocks['b:a'], original);
  st = ok(undo(st, ctx)).state;
  assert.equal(Object.keys(st.blocks).length, 0);
  for (let i = 0; i < 12; i++) st = ok(redo(st, ctx)).state;
  assert.deepEqual(st.blocks['b:a'], last);
  const synced = { ...st, blocks: { 'b:a': { ...last, title: 'изменено на сервере' } } };
  // устаревший шаг пропускается: данные не меняются, история не застревает
  const skipped = ok(undo(synced, ctx));
  assert.deepEqual(skipped.state.blocks, synced.blocks);
  assert.equal(skipped.changes.length, 0);
  assert.equal(skipped.state.undo.length, synced.undo.length - 1);
});

test('скрытое не предлагается в тот же день; отмена возвращает', () => {
  const s = run([task('a')]).suggestions[0];
  const st = ok(dispatch(emptyState(), { type: 'dismiss', suggestion: s }, ctx)).state;
  assert.notEqual(run([task('a')], { dismissed: st.dismissed }).suggestions[0]?.date, s.date);
  assert.deepEqual(ok(undo(st, ctx)).state.dismissed, []);
});

test('режимы', () => {
  const list = run([task('a', { priority: 4 }), task('b', { priority: 1 })]).suggestions;
  assert.equal(autoPick('suggest', list, 0.6).length, 0);
  assert.equal(autoPick('auto', list, 0.6).length, 2);
  assert.ok(autoPick('semi', list, 2).length === 0);
});

test('смена зоны: floating сохраняет настенное время, fixed — момент', () => {
  const base = accepted([task('a'), task('b')]).state;
  base.blocks['b:b'] = { ...base.blocks['b:b'], anchor: 'fixed' };
  const r = changeTimeZone(base, 'Europe/London', { ...ctx, events: [] });
  assert.equal(toLocal(r.state.blocks['b:a'].start, 'Europe/London').minutes, toLocal(base.blocks['b:a'].start, TZ).minutes);
  assert.equal(r.state.blocks['b:b'].start, base.blocks['b:b'].start);
});

test('уведомления: перенос, удаление, идемпотентность', async () => {
  const os = new Map<string, Alarm>();
  let writes = 0;
  const adapter = {
    pending: async () => [...os.values()],
    schedule: async (a: Alarm) => { writes++; os.set(a.id, a); },
    cancel: async (id: string) => { writes++; os.delete(id); },
  };
  let st = accepted([task('a')]).state;
  const sync = () => reconcile(adapter, Object.values(st.blocks) as Block[], NOW, S);
  await sync(); await sync();
  assert.equal(writes, 1);
  st = ok(dispatch(st, { type: 'move', id: 'b:a', start: at('2026-12-30', 11) }, ctx)).state;
  await sync();
  assert.equal(os.get('b:a')!.fireAt, at('2026-12-30', 10, 55));
  st = ok(dispatch(st, { type: 'remove', id: 'b:a' }, ctx)).state;
  await sync();
  assert.equal(os.size, 0);
});

test('SQLite: транзакция, outbox, восстановление после перезапуска и откат', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('src/schema.sql', 'utf8'));
  let n = 0;
  const r = accepted([task('a')]);
  commit(db as any, r.state, r.changes, NOW, () => `op${n++}`);
  const restored = load(db as any);
  assert.deepEqual(restored.blocks, r.state.blocks);
  assert.ok(undo(restored, ctx).ok);
  const m = ok(dispatch(restored, { type: 'remove', id: 'b:a' }, ctx));
  assert.throws(() => commit(db as any, m.state, m.changes, NOW, () => 'op0')); // дубль op_id
  assert.equal(Object.keys(load(db as any).blocks).length, 1);
  assert.equal(db.prepare('SELECT count(*) c FROM outbox').get()!.c, 1);
});

test('производительность: 200 задач, 7 дней', () => {
  const tasks = Array.from({ length: 200 }, (_, i) =>
    task(`p${i}`, { durationMin: 15 + (i % 6) * 15, priority: (1 + (i % 4)) as 1, energy: (['low', 'medium', 'high'] as const)[i % 3] }));
  const t0 = performance.now();
  const p = run(tasks, { settings: { ...S, horizonDays: 7, maxAutoPerDay: 12, includeWeekends: true } });
  const ms = performance.now() - t0;
  console.log(`perf: ${p.suggestions.length} слотов за ${ms.toFixed(0)} мс`);
  assert.ok(ms < 2000);
});

test('новое событие поверх принятого слота обнаруживается; принятые слоты не съедают резерв', () => {
  const st = accepted([task('a')]).state;
  const b = st.blocks['b:a'];
  const late = { id: 'late', title: 'Срочный созвон', start: b.start, end: b.end };
  assert.equal(findConflicts(st, ctx).length, 0);
  assert.equal(findConflicts(st, { ...ctx, events: [...events, late] })[0].id, 'b:a');
});
