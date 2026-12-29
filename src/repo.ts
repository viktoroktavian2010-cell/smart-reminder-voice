// Атомарная запись: блоки, outbox и история меняются в одной транзакции.
import type { Block, Ms } from './types.js';
import { emptyState, type Change, type State } from './store.js';

/** Минимальный синхронный драйвер: node:sqlite, better-sqlite3, op-sqlite. */
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): { run(...p: any[]): unknown; all(...p: any[]): any[] };
}

export function commit(db: Db, state: State, changes: Change[], now: Ms, opId: () => string) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const upsert = db.prepare('INSERT OR REPLACE INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?)');
    const del = db.prepare('DELETE FROM blocks WHERE id = ?');
    const out = db.prepare('INSERT INTO outbox (op_id, entity_id, op, payload_json, created_at) VALUES (?,?,?,?,?)');
    for (const { kind, id, after: b } of changes) {
      if (kind === 'task') continue; // задачи в эталонном SQLite-репозитории не пишутся
      if (b) upsert.run(b.id, b.taskId, b.title, b.category, b.start, b.end, +b.pinned, b.source, b.anchor, b.timeZone);
      else del.run(id);
      out.run(opId(), id, b ? 'upsert' : 'delete', b ? JSON.stringify(b) : null, now);
    }
    db.exec('DELETE FROM dismissed; DELETE FROM history');
    const d = db.prepare('INSERT OR IGNORE INTO dismissed VALUES (?)');
    state.dismissed.forEach(k => d.run(k));
    const h = db.prepare('INSERT INTO history VALUES (?,?,?)');
    for (const stack of ['undo', 'redo'] as const)
      state[stack].forEach((e, i) => h.run(stack, i, JSON.stringify(e)));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function load(db: Db): State {
  const state = emptyState();
  for (const r of db.prepare('SELECT * FROM blocks').all()) {
    // порядок ключей совпадает с тем, что создаёт store.ts (важно для проверки в undo)
    const b: Block = {
      id: r.id, taskId: r.task_id, title: r.title, category: r.category, start: r.start_utc, end: r.end_utc,
      pinned: !!r.pinned, source: r.source, anchor: r.anchor, timeZone: r.time_zone,
    };
    state.blocks[b.id] = b;
  }
  state.dismissed = db.prepare('SELECT key FROM dismissed').all().map(r => r.key);
  for (const r of db.prepare('SELECT * FROM history ORDER BY stack, pos').all())
    state[r.stack as 'undo' | 'redo'].push(JSON.parse(r.entry_json));
  return state;
}
