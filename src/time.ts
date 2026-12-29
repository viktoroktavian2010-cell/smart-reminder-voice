import type { Ms } from './types.js';

export const MIN = 60_000;
const cache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string) {
  let f = cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    cache.set(tz, f);
  }
  return f;
}

export interface Local { date: string; minutes: number; weekday: number; }

export function toLocal(utc: Ms, tz: string): Local {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(utc)) p[x.type] = x.value;
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, minutes: +p.hour * 60 + +p.minute, weekday: new Date(date + 'T00:00:00Z').getUTCDay() };
}

function wallAsUtc(utc: Ms, tz: string): Ms {
  const l = toLocal(utc, tz);
  return Date.parse(l.date + 'T00:00:00Z') + l.minutes * MIN;
}

/**
 * Локальное «дата + минуты» -> UTC. minutes может быть >= 1440 (следующий день).
 * DST: несуществующее время сдвигается вперёд, повторяющееся берётся первым.
 */
export function toUtc(date: string, minutes: number, tz: string): Ms {
  const wall = Date.parse(date + 'T00:00:00Z') + minutes * MIN;
  const offsets = [-864e5, 864e5].map(d => wallAsUtc(wall + d, tz) - (wall + d));
  const hits = offsets.map(o => wall - o).filter(c => wallAsUtc(c, tz) === wall);
  return hits.length ? Math.min(...hits) : wall - Math.min(...offsets);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
}
