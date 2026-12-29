import { flushOutbox, type OutboxOp } from './idb.js';

/** Сигнал «данные изменились»: BroadcastChannel, иначе событие storage. */
export function tabChannel(onChange: () => void, name = 'smart-reminder') {
  if ('BroadcastChannel' in globalThis) {
    const bc = new BroadcastChannel(name);
    bc.onmessage = onChange;
    return { notify: () => bc.postMessage('changed'), close: () => bc.close() };
  }
  const key = `${name}-sync`;
  const listener = (e: StorageEvent) => { if (e.key === key) onChange(); };
  addEventListener('storage', listener);
  return {
    notify: () => { try { localStorage.setItem(key, `${Date.now()}-${Math.random()}`); } catch { /* недоступно */ } },
    close: () => removeEventListener('storage', listener),
  };
}

/** Отправка включается только если задан VITE_SYNC_URL. Иначе очередь копится локально. */
export async function sync(db: IDBDatabase, url: string | undefined) {
  if (!url || !navigator.onLine) return;
  const send = async (op: OutboxOp) => {
    const res = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': op.opId },
      body: JSON.stringify({ entityType: op.entityType, entityId: op.entityId, op: op.op, payload: op.payload, baseVersion: op.baseVersion, version: op.version }),
    });
    if (!res.ok) throw new Error(`sync ${res.status}`);
  };
  // Отправляет только одна вкладка одновременно.
  if (navigator.locks) await navigator.locks.request('smart-reminder-outbox', { ifAvailable: true }, async lock => { if (lock) await flushOutbox(db, send); });
  else await flushOutbox(db, send);
}
