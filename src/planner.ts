import type { Block, BusyEvent, Ms, Plan, Settings, Suggestion, Task, Window } from './types.js';
import type { Profile } from './profile.js';
import { MIN, toLocal } from './time.js';
import { classify, detectWindows } from './windows.js';

export interface PlanInput {
  now: Ms; tasks: Task[]; events: BusyEvent[]; blocks: Block[];
  settings: Settings; profile: Profile; dismissed?: string[]; // "taskId@YYYY-MM-DD"
}

interface Start { at: Ms; hour: number; weekday: number; }

function startsIn(w: Window, tz: string): Start[] {
  const out: Start[] = [];
  const step = 15 * MIN;
  for (let at = w.start; at < w.end; at = Math.floor(at / step) * step + step) {
    const l = toLocal(at, tz);
    out.push({ at, hour: Math.floor(l.minutes / 60), weekday: l.weekday });
  }
  return out;
}

const DEMAND = { high: 1, medium: 0.6, low: 0.25 };

export function scoreSlot(
  t: Task, start: Start, w: Window, profile: Profile, now: Ms, neighbors: { end: Ms; start: Ms; category: string }[],
) {
  const end = start.at + t.durationMin * MIN;
  // Срочность: 1 для просроченных, затухает с удалением дедлайна (постоянная 3 дня).
  const urgency = t.deadline === undefined ? 0.15 : Math.exp(-Math.max(0, t.deadline - now) / (3 * 864e5));
  const priority = (t.priority - 1) / 3;
  const fit = Math.min(1, t.durationMin / w.minutes);
  const strength = profile.strength(start.weekday, start.hour, t.energy, t.category);
  // Тяжёлые задачи тянутся к пикам, лёгкие уступают им место.
  const energy = 1 - Math.abs(DEMAND[t.energy] - strength);
  const soon = Math.exp(-Math.max(0, start.at - now) / (2 * 864e5));
  const deferPenalty = Math.min(0.15, t.rescheduleCount * 0.03);
  const switchPenalty = neighbors.some(n =>
    n.category !== t.category && (Math.abs(start.at - n.end) <= 15 * MIN || Math.abs(n.start - end) <= 15 * MIN)) ? 0.03 : 0;
  const parts = { urgency, priority, fit, energy, soon, deferPenalty, switchPenalty };
  const score = 0.28 * urgency + 0.22 * priority + 0.14 * fit + 0.26 * energy + 0.10 * soon
    - deferPenalty - switchPenalty;
  return { score, parts, strength };
}

function reasonFor(t: Task, strength: number, parts: Record<string, number>, w: Window): string {
  if (t.deadline !== undefined && parts.urgency > 0.6) return 'успеваешь до дедлайна';
  if (t.energy === 'high' && strength >= 0.65) return 'пик фокуса';
  if (w.type === 'quick') return 'короткая пауза';
  if (t.energy === 'low' && strength < 0.55) return 'спокойное время для рутины';
  return 'хорошо помещается в окно';
}

/** Детерминированное жадное назначение: каждый раз лучшая пара «задача — старт». */
export function plan(input: PlanInput): Plan {
  const { now, settings: s, profile } = input;
  const dismissed = new Set(input.dismissed ?? []);
  const { windows, days } = detectWindows(now, input.events, input.blocks, s);
  const placed = new Set(input.blocks.map(b => b.taskId));
  const pool = input.tasks.filter(t => !t.done && !placed.has(t.id)).sort((a, b) => a.id.localeCompare(b.id));

  const capacity = new Map(days.map(d => [d.date, d.capacityMin]));
  const count = new Map<string, number>();
  for (const b of input.blocks) if (b.source === 'auto') {
    const d = toLocal(b.start, s.timeZone).date;
    count.set(d, (count.get(d) ?? 0) + 1);
  }
  const neighbors = input.blocks.map(b => ({ start: b.start, end: b.end, category: b.category }));
  let free = windows.map(w => ({ w, starts: startsIn(w, s.timeZone) }));
  const suggestions: Suggestion[] = [];

  while (pool.length) {
    let best: { i: number; f: number; at: Ms; score: number; parts: Record<string, number>; strength: number } | undefined;
    free.forEach(({ w, starts }, f) => {
      if ((count.get(w.date) ?? 0) >= s.maxAutoPerDay) return;
      const cap = capacity.get(w.date) ?? 0;
      pool.forEach((t, i) => {
        const len = t.durationMin * MIN;
        if (t.durationMin <= 0 || t.durationMin + 2 * s.bufferMin > cap || w.start + len > w.end) return;
        if (dismissed.has(`${t.id}@${w.date}`)) return;
        for (const st of starts) {
          if (st.at + len > w.end) break;
          if (t.notBefore !== undefined && st.at < t.notBefore) continue;
          // Просроченные можно ставить; непросроченные обязаны закончиться до дедлайна.
          if (t.deadline !== undefined && t.deadline > now && st.at + len > t.deadline) break;
          const r = scoreSlot(t, st, w, profile, now, neighbors);
          if (!best || r.score > best.score + 1e-9) best = { i, f, at: st.at, ...r };
        }
      });
    });
    if (!best) break;

    const t = pool[best.i];
    const { w } = free[best.f];
    const end = best.at + t.durationMin * MIN;
    suggestions.push({
      id: `s:${t.id}:${best.at}`, taskId: t.id, title: t.title, category: t.category,
      start: best.at, end, date: w.date, windowType: w.type, score: best.score, parts: best.parts,
      reason: reasonFor(t, best.strength, best.parts, w),
    });
    pool.splice(best.i, 1);
    capacity.set(w.date, capacity.get(w.date)! - t.durationMin - 2 * s.bufferMin);
    count.set(w.date, (count.get(w.date) ?? 0) + 1);
    neighbors.push({ start: best.at, end, category: t.category });

    // Остатки окна (с буферами) снова доступны.
    const buf = s.bufferMin * MIN;
    const rest: [Ms, Ms][] = [[w.start, best.at - buf], [end + buf, w.end]];
    const pieces = rest.filter(([a, b]) => (b - a) / MIN >= s.minWindowMin).map(([a, b]) => {
      const nw: Window = { start: a, end: b, minutes: (b - a) / MIN, type: classify((b - a) / MIN, s), date: w.date };
      return { w: nw, starts: startsIn(nw, s.timeZone) };
    });
    free = [...free.slice(0, best.f), ...pieces, ...free.slice(best.f + 1)];
  }

  const unscheduled = pool.map(t => ({
    taskId: t.id,
    why: t.deadline !== undefined && t.deadline <= now + s.horizonDays * 864e5
      ? 'не помещается до дедлайна'
      : windows.every(w => w.minutes < t.durationMin) ? 'нет окна нужной длины' : 'лимит или резерв дня',
  }));
  suggestions.sort((a, b) => a.start - b.start);
  return { suggestions, unscheduled, windows, days };
}
