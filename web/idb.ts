// IndexedDB v2. Каждая команда читает свежие данные и пишет результат в ОДНОЙ readwrite-транзакции,
// поэтому две вкладки не могут затереть изменения друг друга.
import type { Task } from '../src/types.js';
import { emptyState, type Change, type Kind, type Result, type State } from '../src/store.js';
import type { ExecutionLog } from '../src/log.js';
import type { Stamp } from '../src/merge.js';

export const DB_VERSION = 2;

export interface VersionMeta extends Stamp { key: string; version: number; deleted: boolean; }
export interface OutboxOp {
  seq?: number; opId: string; entityType: Kind; entityId: string; op: 'upsert' | 'delete';
  payload: unknown; baseVersion: number; version: number; createdAt: number;
  status: 'pending' | 'sending'; claimedAt?: number; maybeSent?: boolean;
}
export interface Snapshot { state: State; versions: Record<string, VersionMeta>; logs: ExecutionLog[]; rev: number; }

const ALL = ['tasks', 'blocks', 'versions', 'meta', 'outbox', 'execution_logs'];
const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;
const storeOf = (kind: Kind) => (kind === 'task' ? 'tasks' : 'blocks');

function migrate(db: IDBDatabase, tx: IDBTransaction, from: number) {
  if (from < 1) {
    db.createObjectStore('blocks', { keyPath: 'id' });
    db.createObjectStore('meta');
    db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex('opId', 'opId', { unique: true });
    db.createObjectStore('habit_events', { keyPath: 'seq', autoIncrement: true });
  }
  if (from < 2) {
    db.createObjectStore('tasks', { keyPath: 'id' });
    db.createObjectStore('versions', { keyPath: 'key' });
    const logs = db.createObjectStore('execution_logs', { keyPath: 'id' });
    for (const field of ['taskId', 'timestamp', 'action', 'dayOfWeek', 'hour', 'reverts']) logs.createIndex(field, field);
    logs.createIndex('dayHour', ['dayOfWeek', 'hour']);
    if (from < 1) return;

    // Существующие блоки получают версию 1; updatedAt = 0: любое новое изменение свежее.
    tx.objectStore('blocks').openCursor().onsuccess = function () {
      const c = (this as IDBRequest<IDBCursorWithValue | null>).result;
      if (!c) return;
      tx.objectStore('versions').put({ key: keyOf('block', c.value.id), version: 1, updatedAt: 0, clientId: '', deleted: false });
      c.continue();
    };
    // Неотправленный outbox: оставляем последнюю операцию на каждую запись (идём с конца).
    const seen = new Set<string>();
    tx.objectStore('outbox').openCursor(null, 'prev').onsuccess = function () {
      const c = (this as IDBRequest<IDBCursorWithValue | null>).result;
      if (!c) return;
      if (seen.has(c.value.entityId)) c.delete();
      else {
        seen.add(c.value.entityId);
        c.update({ ...c.value, entityType: 'block', baseVersion: 0, version: 1, status: 'pending' });
      }
      c.continue();
    };
    // Шаги истории получают id.
    const meta = tx.objectStore('meta');
    meta.get('state').onsuccess = function () {
      const m = (this as IDBRequest).result;
      if (!m) return;
      const tag = (list: any[] = [], p: string) => list.map((e, i) => ({ id: `v1-${p}-${i}`, ...e }));
      meta.put({ ...m, undo: tag(m.undo, 'u'), redo: tag(m.redo, 'r') }, 'state');
    };
  }
}

export interface OpenHooks { onBlocked?(): void; onVersionChange?(): void; }

export function openDb(name = 'smart-reminder', hooks: OpenHooks = {}): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = e => migrate(req.result, req.transaction!, e.oldVersion);
    // Старая вкладка ещё держит соединение: запрос продолжится, когда она закроется.
    req.onblocked = () => hooks.onBlocked?.();
    req.onsuccess = () => {
      const db = req.result;
      // Другой вкладке нужно обновить схему: освобождаем соединение сразу.
      db.onversionchange = () => { db.close(); hooks.onVersionChange?.(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

interface Read { snapshot: Snapshot; outbox: OutboxOp[]; meta: any; }

/** Читает всё и вызывает done синхронно, пока транзакция ещё активна. */
function read(tx: IDBTransaction, done: (r: Read) => void) {
  const q = {
    tasks: tx.objectStore('tasks').getAll(), blocks: tx.objectStore('blocks').getAll(),
    versions: tx.objectStore('versions').getAll(), logs: tx.objectStore('execution_logs').getAll(),
    outbox: tx.objectStore('outbox').getAll(), meta: tx.objectStore('meta').get('state'),
  };
  q.meta.onsuccess = () => { // запросы выполняются по порядку: этот последний
    const state = emptyState();
    for (const t of q.tasks.result) state.tasks[t.id] = t;
    for (const b of q.blocks.result) state.blocks[b.id] = b;
    const meta = q.meta.result ?? {};
    state.dismissed = meta.dismissed ?? [];
    state.undo = meta.undo ?? [];
    state.redo = meta.redo ?? [];
    const versions = Object.fromEntries((q.versions.result as VersionMeta[]).map(v => [v.key, v]));
    done({ snapshot: { state, versions, logs: q.logs.result, rev: meta.rev ?? 0 }, outbox: q.outbox.result, meta });
  };
}

function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, body: (tx: IDBTransaction, set: (v: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let value: T, failure: unknown;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(failure ?? tx.error);
    try {
      body(tx, v => { value = v; });
    } catch (e) { failure = e; tx.abort(); }
  });
}

export const load = (db: IDBDatabase) =>
  transact<Snapshot>(db, ALL, 'readonly', (tx, set) => read(tx, r => set(r.snapshot)));

export interface Writer { clientId: string; now: number; opId?: () => string; }
export type StampOf = (kind: Kind, id: string) => Stamp | undefined;

/** Выполняет команду на актуальных данных. make обязан быть синхронным. */
export function execute(db: IDBDatabase, who: Writer, make: (state: State, stampOf: StampOf) => Result) {
  const opId = who.opId ?? (() => crypto.randomUUID());
  return new Promise<{ result: Result; snapshot: Snapshot }>((resolve, reject) => {
    const tx = db.transaction(ALL, 'readwrite');
    let out: { result: Result; snapshot: Snapshot };
    let failure: unknown;
    tx.oncomplete = () => resolve(out);
    tx.onabort = () => reject(failure ?? tx.error);
    read(tx, ({ snapshot, outbox, meta }) => {
      try {
        const result = make(snapshot.state, (k, id) => snapshot.versions[keyOf(k, id)]);
        out = { result, snapshot };
        if (!result.ok || result.state === snapshot.state) return;
        const versions = { ...snapshot.versions };
        for (const change of result.changes) writeChange(tx, change, versions, outbox, who, opId);
        for (const log of result.logs ?? []) tx.objectStore('execution_logs').add(log);
        const rev = snapshot.rev + 1;
        const { dismissed, undo, redo } = result.state;
        tx.objectStore('meta').put({ ...meta, rev, dismissed, undo, redo }, 'state');
        out = { result, snapshot: { state: result.state, versions, logs: [...snapshot.logs, ...(result.logs ?? [])], rev } };
      } catch (e) { failure = e; tx.abort(); }
    });
  });
}

function writeChange(
  tx: IDBTransaction, c: Change, versions: Record<string, VersionMeta>, outbox: OutboxOp[], who: Writer, opId: () => string,
) {
  const kind = c.kind ?? 'block';
  const key = keyOf(kind, c.id);
  const base = versions[key]?.version ?? 0;
  const meta = { key, version: base + 1, updatedAt: who.now, clientId: who.clientId, deleted: !c.after };
  versions[key] = meta;
  if (c.after) tx.objectStore(storeOf(kind)).put(c.after);
  else tx.objectStore(storeOf(kind)).delete(c.id);
  tx.objectStore('versions').put(meta);

  // На запись не больше одной ожидающей операции: undo заменяет неотправленное, а не добавляет второе.
  const store = tx.objectStore('outbox');
  const pending = outbox.filter(o => o.status === 'pending' && o.entityType === kind && o.entityId === c.id).at(-1);
  if (pending) {
    store.delete(pending.seq!);
    // Создали и отменили до отправки: серверу сообщать нечего.
    if (!c.after && pending.baseVersion === 0 && !pending.maybeSent) return;
  }
  store.add({
    opId: opId(), entityType: kind, entityId: c.id, op: c.after ? 'upsert' : 'delete', payload: c.after,
    baseVersion: pending?.baseVersion ?? base, version: meta.version, createdAt: who.now,
    status: 'pending', maybeSent: pending?.maybeSent,
  } satisfies OutboxOp);
}

/** Однократное наполнение задачами (в том числе после миграции с v1). */
export function seedTasks(db: IDBDatabase, tasks: Task[]) {
  return transact<void>(db, ['tasks', 'meta'], 'readwrite', tx => {
    const meta = tx.objectStore('meta');
    meta.get('seeded').onsuccess = function () {
      if ((this as IDBRequest).result) return;
      for (const t of tasks) tx.objectStore('tasks').put(t);
      meta.put(true, 'seeded');
    };
  });
}

export const clearLogs = (db: IDBDatabase) =>
  transact<void>(db, ['execution_logs'], 'readwrite', tx => { tx.objectStore('execution_logs').clear(); });

// ---- отправка outbox ----
const LEASE_MS = 60_000;

/** Берёт самую старую операцию в работу. */
export function claimNext(db: IDBDatabase, now: number) {
  return transact<OutboxOp | undefined>(db, ['outbox'], 'readwrite', (tx, set) => {
    const store = tx.objectStore('outbox');
    store.getAll().onsuccess = function () {
      const first = ((this as IDBRequest).result as OutboxOp[])[0];
      if (!first || (first.status === 'sending' && now - first.claimedAt! < LEASE_MS)) return;
      const claimed: OutboxOp = { ...first, status: 'sending', claimedAt: now, maybeSent: true };
      store.put(claimed);
      set(claimed);
    };
  });
}

export const ack = (db: IDBDatabase, seq: number) =>
  transact<void>(db, ['outbox'], 'readwrite', tx => { tx.objectStore('outbox').delete(seq); });

export function release(db: IDBDatabase, op: OutboxOp) {
  return transact<void>(db, ['outbox'], 'readwrite', tx => {
    const store = tx.objectStore('outbox');
    store.getAll().onsuccess = function () {
      const all = (this as IDBRequest).result as OutboxOp[];
      const later = all.find(o => o.seq! > op.seq! && o.entityType === op.entityType && o.entityId === op.entityId);
      // Пока отправляли, запись изменили: старую операцию не повторяем, её заменяет новая.
      if (later) {
        store.delete(op.seq!);
        store.put({ ...later, baseVersion: op.baseVersion, maybeSent: true });
      } else store.put({ ...op, status: 'pending' });
    };
  });
}

export async function flushOutbox(db: IDBDatabase, send: (op: OutboxOp) => Promise<void>) {
  for (let op = await claimNext(db, Date.now()); op; op = await claimNext(db, Date.now())) {
    try { await send(op); } catch { await release(db, op); return; }
    await ack(db, op.seq!);
  }
}
