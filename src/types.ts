// Все моменты времени: UTC, миллисекунды. Локальное время вычисляется только по IANA-зоне.
export type Ms = number;
export type Energy = 'low' | 'medium' | 'high';
export type WindowType = 'deep' | 'admin' | 'quick';
export type Mode = 'suggest' | 'semi' | 'auto';

export interface Settings {
  mode: Mode;
  timeZone: string;            // например Europe/Kyiv
  horizonDays: number;         // 1..7
  workStartMin: number;        // минуты от локальной полуночи
  workEndMin: number;          // если <= start, окно переходит через полночь
  quietStartMin: number;
  quietEndMin: number;
  includeWeekends: boolean;
  minWindowMin: number;        // >= 15
  deepWorkMin: number;         // 45..90
  bufferMin: number;           // 5..15
  reserveRatio: number;        // 0.15..0.20
  maxAutoPerDay: number;
  notifyLeadMin: number;
  semiThreshold: number;       // semi: автоматически принимать score >= порога
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'suggest', timeZone: 'Europe/Kyiv', horizonDays: 3,
  workStartMin: 9 * 60, workEndMin: 19 * 60, quietStartMin: 22 * 60, quietEndMin: 8 * 60,
  includeWeekends: false, minWindowMin: 15, deepWorkMin: 60, bufferMin: 10,
  reserveRatio: 0.18, maxAutoPerDay: 5, notifyLeadMin: 5, semiThreshold: 0.65,
};

/** События календаря, дорога, DND, привычки (уже развёрнутые в экземпляры). */
export interface BusyEvent { id: string; title: string; start: Ms; end: Ms; travelMin?: number; }

export interface Task {
  id: string; title: string; category: string; tags?: string[];
  durationMin: number; priority: 1 | 2 | 3 | 4; energy: Energy;
  deadline?: Ms; notBefore?: Ms; rescheduleCount: number; done?: boolean; deleted?: boolean;
}

export interface Block {
  id: string; taskId: string; title: string; category: string;
  start: Ms; end: Ms;
  pinned: boolean;
  source: 'manual' | 'auto';
  /** floating: «в 10:00 там, где я сейчас»; fixed: конкретный момент (созвон). */
  anchor: 'floating' | 'fixed';
  timeZone: string;
}

export interface Window { start: Ms; end: Ms; minutes: number; type: WindowType; date: string; }
export interface DayLoad { date: string; workMin: number; busyMin: number; capacityMin: number; }

export interface Suggestion {
  id: string; taskId: string; title: string; category: string;
  start: Ms; end: Ms; date: string; windowType: WindowType;
  score: number; reason: string; parts: Record<string, number>;
}
export interface Plan {
  suggestions: Suggestion[];
  unscheduled: { taskId: string; why: string }[];
  windows: Window[];
  days: DayLoad[];
}
