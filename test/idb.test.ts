import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimNext, execute, flushOutbox, load, openDb, release, seedTasks, type OutboxOp } from '../web/idb.js';
import { dispatch, undo, redo, type Command, type Ctx } from '../src/store.js';
import { toHistory, effective } from '../src/log.js';
import { buildProfile } from '../src/profile.js';
import { DEFAULT_SETTINGS, type Block, type Suggestion, type Task } from '../src/types.js';
import { toUtc } from '../src/time.js';

const TZ = 'Europe/Kyiv';
const NOW = toUtc('2026-12-29', 8 * 60, TZ);
const task: Task = { id: 'a', title: 'Отчёт', category: 'work', durationMin: 30, priority: 2, energy: 'high', rescheduleCount: 0 };
const slot: Suggestion = { id: 's', taskId: 'a', title: 'Отчёт', category: 'work', date: '2026-12-29', windowType: 'deep', score: 1, reason: '', parts: {},
  start: toUtc('2026-12-29', 11 * 60, TZ), end: toUtc('2026-12-29', 11 * 60 + 30, TZ) };
let n = 0;

async function open(name = `db${n++}`) {
  const db = await openDb(name);
  await seedTasks(db, [task]);
  return db;
}
const exec = (db: IDBDatabase, make: (s: any, c: Ctx) => any, clientId = 'A', now = NOW) =>
  execute(db, { clientId, now }, (s, stampOf) => make(s, { now, events: [], settings: DEFAULT_SETTINGS, clientId, stampOf }));
const cmd = (db: IDBDatabase, c: Command, clientId = 'A', now = NOW) => exec(db, (s, ctx) => dispatch(s, c, ctx), clientId, now);
const all = <T>(db: IDBDatabase, store: string) => new Promise<T[]>(res => {
  const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result);
});
const accept: Command = { type: 'accept', suggestions: [slot] };

test('миграция v1 -> v2 сохраняет блоки и историю, уплотняет outbox', async () => {
  const block: Block = { id: 'b:a', taskId: 'a', title: 'Отчёт', category: 'work', start: slot.start, end: slot.end, pinned: true, source: 'auto', anchor: 'floating', timeZone: TZ };
  await new Promise<void>(res => {
    const req = indexedDB.open('old', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('blocks', { keyPath: 'id' }).put(block);
      d.createObjectStore('meta').put({ rev: 3, dismissed: ['x@d'], undo: [{ label: 'pin', changes: [], hidden: [] }], redo: [] }, 'state');
      const o = d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      o.createIndex('opId', 'opId', { unique: true });
      o.add({ opId: '1', entityId: 'b:a', op: 'upsert', payload: block });
      o.add({ opId: '2', entityId: 'b:a', op: 'upsert', payload: block });
      d.createObjectStore('habit_events', { keyPath: 'seq', autoIncrement: true });
    };
    req.onsuccess = () => { req.result.close(); res(); };
  });
  const db = await openDb('old');
  const s = await load(db);
  assert.deepEqual(s.state.blocks['b:a'], block);
  assert.equal(s.rev, 3);
  assert.equal(s.state.undo[0].id, 'v1-u-0');
  assert.equal(s.versions['block:b:a'].version, 1);
  const ops = await all<OutboxOp>(db, 'outbox');
  assert.deepEqual([ops.length, ops[0].opId, ops[0].status], [1, '2', 'pending']);
  db.close();
});

test('журнал: пропуск и выполнение пишутся, отмена убирает их из профиля', async () => {
  const db = await open();
  await cmd(db, accept);
  await cmd(db, { type: 'skip', taskId: 'a' });
  let s = await load(db);
  assert.deepEqual([s.logs[0].action, s.logs[0].hour, s.logs[0].dayOfWeek], ['skipped', 11, 2]);
  const before = buildProfile([], NOW).strength(2, 11, 'high', 'work');
  assert.ok(buildProfile(toHistory(s.logs), NOW).strength(2, 11, 'high', 'work') < before);
  await exec(db, (st, c) => undo(st, c));
  s = await load(db);
  assert.equal(effective(s.logs).length, 0);
  assert.equal(s.logs.length, 2);
  await exec(db, (st, c) => redo(st, c));
  assert.equal(effective((await load(db)).logs).length, 1);
  await cmd(db, { type: 'complete', taskId: 'a' });
  await cmd(db, { type: 'uncomplete', taskId: 'a' });
  assert.deepEqual(effective((await load(db)).logs).map(l => l.action), ['skipped']);
  db.close();
});

test('две вкладки: разные поля объединяются, общее поле решает LWW и clientId', async () => {
  const a = await open('two'), b = await openDb('two');
  const base = (await load(a)).state.tasks.a;
  const edit = (patch: Partial<Task>, editedAt: number): Command => ({ type: 'editTask', base, patch, editedAt });
  await Promise.all([
    cmd(a, edit({ title: 'Из A' }, NOW + 10), 'A', NOW + 10),
    cmd(b, edit({ priority: 4 }, NOW + 20), 'B', NOW + 20),
  ]);
  let t = (await load(a)).state.tasks.a;
  assert.deepEqual([t.title, t.priority], ['Из A', 4]);
  const stale = await cmd(b, edit({ title: 'Старое' }, NOW + 1), 'B', NOW + 30);
  assert.ok(stale.result.ok && stale.result.note?.includes('title'));
  await cmd(a, edit({ title: 'ничья, младший id' }, NOW + 10), '0', NOW + 40);
  t = (await load(a)).state.tasks.a;
  assert.equal(t.title, 'Из A');
  assert.equal((await load(a)).versions['task:a'].version, 2);
  a.close(); b.close();
});

test('undo не повторяет отправку и не затирает более свежее', async () => {
  const db = await open();
  await cmd(db, accept);
  await exec(db, (s, c) => undo(s, c));
  assert.equal((await all(db, 'outbox')).length, 0); // создали и отменили офлайн

  const base = (await load(db)).state.tasks.a;
  await cmd(db, { type: 'editTask', base, patch: { title: 'A' }, editedAt: NOW });
  const mid = (await load(db)).state.tasks.a;
  const aTop = (await load(db)).state.undo.at(-1)!.id;
  await cmd(db, { type: 'editTask', base: mid, patch: { title: 'B' }, editedAt: NOW + 1 }, 'B', NOW + 1);
  const rejected = await exec(db, (s, c) => undo(s, c, aTop));
  assert.equal(rejected.result.ok, false); // сверху уже чужой шаг
  const sent: OutboxOp[] = [];
  await flushOutbox(db, async op => { sent.push(op); });
  assert.deepEqual(sent.map(o => (o.payload as Task).title), ['B']);
  await flushOutbox(db, async op => { sent.push(op); });
  assert.equal(sent.length, 1);
  db.close();
});

test('устаревший шаг истории пропускается, а не блокирует отмену', async () => {
  const db = await open();
  await cmd(db, accept);
  await exec(db, s => ({ ok: true, changes: [{ kind: 'block', id: 'b:a', before: s.blocks['b:a'], after: { ...s.blocks['b:a'], title: 'с сервера' } }],
    state: { ...s, blocks: { 'b:a': { ...s.blocks['b:a'], title: 'с сервера' } } } }));
  await exec(db, (s, c) => undo(s, c));
  const s = await load(db);
  assert.equal(s.state.blocks['b:a'].title, 'с сервера');
  assert.equal(s.state.undo.length, 0);
  db.close();
});

test('изменение во время отправки: неудачная старая операция не повторяется', async () => {
  const db = await open();
  await cmd(db, accept);
  const op = (await claimNext(db, NOW))!;
  await cmd(db, { type: 'remove', id: 'b:a' });
  await release(db, op);
  const ops = await all<OutboxOp>(db, 'outbox');
  assert.deepEqual(ops.map(o => o.op), ['delete']); // сервер мог получить upsert, delete обязателен
  db.close();
});

test('обновление схемы не подвешивается открытым соединением', async () => {
  let notified = false;
  await openDb('vc', { onVersionChange: () => { notified = true; } });
  await new Promise<void>((res, rej) => {
    const req = indexedDB.open('vc', 3);
    req.onblocked = () => rej(new Error('blocked'));
    req.onsuccess = () => { req.result.close(); res(); };
  });
  assert.ok(notified);
});
