// Журнал выполнений: только локально, в outbox не попадает.
import type { Energy, Ms, Task } from './types.js';
import type { HistoryEvent, Outcome } from './profile.js';
import { toLocal } from './time.js';

export type ExecutionAction = 'completed' | 'snoozed' | 'skipped' | 'deleted' | 'restored';

export interface ExecutionLog {
  id: string; taskId: string; action: ExecutionAction;
  timestamp: Ms;          // когда нажали
  slotAt: Ms;             // к какому времени относится: слот (snoozed/skipped) или момент выполнения
  dayOfWeek: number; hour: number; timeZone: string;
  category: string; energy: Energy;
  reverts?: string;       // для restored: id отменённой записи
}

export function makeLog(
  id: string, task: Task, action: ExecutionAction, now: Ms, slotAt: Ms, timeZone: string, reverts?: string,
): ExecutionLog {
  const l = toLocal(slotAt, timeZone);
  return {
    id, taskId: task.id, action, timestamp: now, slotAt, timeZone,
    dayOfWeek: l.weekday, hour: Math.floor(l.minutes / 60),
    category: task.category, energy: task.energy, ...(reverts ? { reverts } : {}),
  };
}

const OUTCOME: Partial<Record<ExecutionAction, Outcome>> = { completed: 'done', snoozed: 'rescheduled', skipped: 'skipped' };

/** Отменённые записи не участвуют в профиле; deleted и restored не оцениваются. */
export function effective(logs: ExecutionLog[]): ExecutionLog[] {
  const reverted = new Set(logs.map(l => l.reverts).filter(Boolean));
  return logs.filter(l => OUTCOME[l.action] && !reverted.has(l.id));
}

export function toHistory(logs: ExecutionLog[]): HistoryEvent[] {
  return effective(logs).map(l => ({
    at: l.slotAt, outcome: OUTCOME[l.action]!, category: l.category, energy: l.energy, timeZone: l.timeZone,
  }));
}
