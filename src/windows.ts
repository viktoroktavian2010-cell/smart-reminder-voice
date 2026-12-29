import type { Block, BusyEvent, DayLoad, Ms, Settings, Window, WindowType } from './types.js';
import { MIN, addDays, toLocal, toUtc } from './time.js';

export type Span = [Ms, Ms];

export function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [s, e] of spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function subtract(base: Span[], cut: Span[]): Span[] {
  const cuts = merge(cut);
  const out: Span[] = [];
  for (let [s, e] of merge(base)) {
    for (const [cs, ce] of cuts) {
      if (ce <= s || cs >= e) continue;
      if (cs > s) out.push([s, cs]);
      s = Math.max(s, ce);
    }
    if (s < e) out.push([s, e]);
  }
  return out;
}

const total = (spans: Span[]) => spans.reduce((a, [s, e]) => a + (e - s) / MIN, 0);

function localSpan(date: string, from: number, to: number, tz: string): Span {
  return [toUtc(date, from, tz), toUtc(date, to <= from ? to + 1440 : to, tz)];
}

export function classify(minutes: number, s: Settings): WindowType {
  return minutes >= s.deepWorkMin ? 'deep' : minutes >= 30 ? 'admin' : 'quick';
}

export function detectWindows(now: Ms, events: BusyEvent[], blocks: Block[], s: Settings) {
  const windows: Window[] = [];
  const days: DayLoad[] = [];
  const buf = s.bufferMin * MIN;
  const busy = merge([
    ...events.map((e): Span => [e.start - buf - (e.travelMin ?? 0) * MIN, e.end + buf + (e.travelMin ?? 0) * MIN]),
    ...blocks.map((b): Span => [b.start - buf, b.end + buf]),
  ]);
  const today = toLocal(now, s.timeZone).date;
  const grid = 5 * MIN;
  const earliest = Math.ceil(now / grid) * grid;

  // i = -1: ночная смена, начавшаяся вчера, может ещё идти.
  for (let i = -1; i < s.horizonDays; i++) {
    const date = addDays(today, i);
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    if (!s.includeWeekends && (weekday === 0 || weekday === 6)) continue;

    const work = localSpan(date, s.workStartMin, s.workEndMin, s.timeZone);
    if (work[1] <= earliest) continue;
    const quiet = [-1, 0, 1].map(d => localSpan(addDays(date, d), s.quietStartMin, s.quietEndMin, s.timeZone));
    const awake = subtract([work], s.quietStartMin === s.quietEndMin ? [] : quiet);
    const free = subtract(awake, [...busy, [0, earliest]]);

    const workMin = total(awake);
    const busyMin = workMin - total(subtract(awake, busy));
    // Резерв считается от всего рабочего дня, а не от остатка.
    const capacityMin = Math.max(0, Math.min(total(free), workMin - busyMin - workMin * s.reserveRatio));
    days.push({ date, workMin, busyMin, capacityMin });

    for (const [start, end] of free) {
      const minutes = (end - start) / MIN;
      if (minutes >= s.minWindowMin) windows.push({ start, end, minutes, type: classify(minutes, s), date });
    }
  }
  return { windows, days };
}
