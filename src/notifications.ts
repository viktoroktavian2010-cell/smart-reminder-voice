import type { Block, Ms, Settings } from './types.js';
import { MIN } from './time.js';

export interface Alarm { id: string; fireAt: Ms; title: string; }
export interface NotificationAdapter {
  pending(): Promise<Alarm[]>;               // то, что реально зарегистрировано в ОС
  schedule(a: Alarm): Promise<void>;         // замена по id
  cancel(id: string): Promise<void>;
}

export const IOS_PENDING_LIMIT = 64;

export function desiredAlarms(blocks: Block[], now: Ms, s: Settings, limit = 60): Alarm[] {
  return blocks
    .map(b => ({ id: b.id, title: b.title, fireAt: Math.max(b.start - s.notifyLeadMin * MIN, now + 5000), start: b.start }))
    .filter(a => a.start > now)
    .sort((a, b) => a.fireAt - b.fireAt)
    .slice(0, limit)
    .map(({ start: _start, ...a }) => a);
}

/**
 * Сверка «желаемое vs зарегистрированное». Идемпотентна: безопасно вызывать после каждой
 * команды, при запуске, после перезагрузки и смены часового пояса.
 */
export async function reconcile(os: NotificationAdapter, blocks: Block[], now: Ms, s: Settings) {
  const want = new Map(desiredAlarms(blocks, now, s).map(a => [a.id, a]));
  const have = new Map((await os.pending()).filter(a => a.id.startsWith('b:')).map(a => [a.id, a]));
  for (const id of have.keys()) if (!want.has(id)) await os.cancel(id);
  for (const a of want.values()) {
    const old = have.get(a.id);
    // «немедленные» будильники не перерегистрируем на каждом проходе
    const same = old && old.title === a.title && (old.fireAt === a.fireAt || a.fireAt === now + 5000);
    if (!same) await os.schedule(a);
  }
}
