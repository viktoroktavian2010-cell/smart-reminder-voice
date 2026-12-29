// Демо-данные. В приложении заменить на свои задачи и календарь.
import type { BusyEvent, Task } from '../src/types.js';
import { addDays, toLocal, toUtc } from '../src/time.js';

export function demoData(now: number, tz: string): { tasks: Task[]; events: BusyEvent[] } {
  const today = toLocal(now, tz).date;
  const at = (day: number, h: number, m = 0) => toUtc(addDays(today, day), h * 60 + m, tz);
  const events = [0, 1, 2, 3, 4, 5, 6].flatMap(d => [
    { id: `standup${d}`, title: 'Стендап', start: at(d, 10), end: at(d, 10, 30) },
    { id: `lunch${d}`, title: 'Обед', start: at(d, 13), end: at(d, 14) },
  ]);
  const t = (id: string, title: string, durationMin: number, priority: Task['priority'], energy: Task['energy'], category: string, deadline?: number): Task =>
    ({ id, title, durationMin, priority, energy, category, deadline, rescheduleCount: 0 });
  return {
    events,
    tasks: [
      t('1', 'Архитектура синхронизации', 90, 4, 'high', 'dev', at(1, 18)),
      t('2', 'Квартальный отчёт', 60, 3, 'high', 'work', at(2, 18)),
      t('3', 'Разобрать почту', 30, 2, 'low', 'admin'),
      t('4', 'Позвонить в банк', 15, 3, 'low', 'admin', at(2, 12)),
      t('5', 'Код-ревью', 45, 3, 'medium', 'dev'),
      t('6', 'Заказать подарки', 20, 2, 'low', 'home', at(2, 15)),
      t('7', 'Прочитать статью', 40, 1, 'medium', 'learn'),
    ],
  };
}
