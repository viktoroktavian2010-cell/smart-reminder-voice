import type { Energy, Ms } from './types.js';
import { toLocal } from './time.js';

export type Outcome = 'done' | 'rescheduled' | 'skipped';
export interface HistoryEvent { at: Ms; outcome: Outcome; category: string; energy: Energy; timeZone: string; }

const VALUE: Record<Outcome, number> = { done: 1, rescheduled: 0.35, skipped: 0 };
const HALF_LIFE_DAYS = 30;
const PRIOR_WEIGHT = 8; // столько «виртуальных наблюдений» весит шаблон холодного старта

/** Шаблон холодного старта: пик утром, спад после обеда, второй подъём днём. */
export function coldStart(hour: number): number {
  if (hour >= 9 && hour < 12) return 0.85;
  if (hour >= 15 && hour < 18) return 0.65;
  if (hour >= 12 && hour < 15) return 0.45;
  return 0.35;
}

export interface Profile {
  /** Ожидаемая успешность 0..1 для данного слота. */
  strength(weekday: number, hour: number, energy: Energy, category: string): number;
}

/** Профиль пересчитывается из журнала, поэтому «сброс» = удалить журнал (или его часть). */
export function buildProfile(history: HistoryEvent[], now: Ms): Profile {
  const stats = new Map<string, [sum: number, weight: number]>();
  const add = (k: string, v: number, w: number) => {
    const c = stats.get(k) ?? [0, 0];
    stats.set(k, [c[0] + v * w, c[1] + w]);
  };
  for (const h of history) {
    const w = Math.pow(0.5, Math.max(0, now - h.at) / 864e5 / HALF_LIFE_DAYS);
    const l = toLocal(h.at, h.timeZone);
    const hour = Math.floor(l.minutes / 60);
    add(`h:${hour}:${h.energy}`, VALUE[h.outcome], w);
    add(`w:${l.weekday}:${hour}:${h.energy}`, VALUE[h.outcome], w);
    add(`c:${h.category}:${hour}`, VALUE[h.outcome], w);
  }
  const shrink = (k: string, prior: number) => {
    const [sum, weight] = stats.get(k) ?? [0, 0];
    return (sum + prior * PRIOR_WEIGHT) / (weight + PRIOR_WEIGHT);
  };
  return {
    strength(weekday, hour, energy, category) {
      const byHour = shrink(`h:${hour}:${energy}`, coldStart(hour));
      const byDay = shrink(`w:${weekday}:${hour}:${energy}`, byHour);
      return 0.7 * byDay + 0.3 * shrink(`c:${category}:${hour}`, byDay);
    },
  };
}
