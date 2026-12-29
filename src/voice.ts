// Разбор фразы: «купить молоко на 15 минут теги дом покупки».
import type { Task } from './types.js';

const TAG = /^(тег|теги|тэг|тэги|метка|метки)$/i;

export function parseVoice(phrase: string): { title: string; tags: string[]; durationMin: number } | null {
  const words = phrase.trim().replace(/[.!?,;]+(\s|$)/g, '$1').split(/\s+/);
  const at = words.findIndex(w => TAG.test(w));
  const tags = at < 0 ? [] : [...new Set(words.slice(at + 1)
    .filter(w => !TAG.test(w) && w.toLowerCase() !== 'и').map(w => w.toLowerCase()))];
  let title = (at < 0 ? words : words.slice(0, at)).join(' ');
  let durationMin = 30;
  const m = title.match(/(^| )на (\d+) мин(ут[уы]?)?$/i);
  if (m && +m[2] >= 5) { durationMin = +m[2]; title = title.slice(0, m.index); }
  return title ? { title: title[0].toUpperCase() + title.slice(1), tags, durationMin } : null;
}

export const voiceTask = (id: string, p: NonNullable<ReturnType<typeof parseVoice>>): Task =>
  ({ id, ...p, category: 'work', priority: 2, energy: 'medium', rescheduleCount: 0 });
