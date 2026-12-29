import { effective, type ExecutionAction } from '../src/log.js';
import type { Scheduler } from './useScheduler.js';

const NAMES: Record<ExecutionAction, string> = {
  completed: 'выполнено', snoozed: 'отложено', skipped: 'пропущено', deleted: 'удалено', restored: 'отменено',
};

export function ProfilePanel({ s }: { s: Scheduler }) {
  const counted = effective(s.logs);
  const hours = [...new Set(counted.map(l => l.hour))].sort((a, b) => a - b);
  const weekday = new Date(s.now).getDay();
  const title = (id: string) => s.state.tasks[id]?.title ?? id;
  return (
    <details className="panel" id="profile">
      <summary>Профиль продуктивности ({counted.length})</summary>
      {!counted.length && <small>Пока нет данных: используется стартовый шаблон.</small>}
      {hours.map(h => {
        const at = counted.filter(l => l.hour === h);
        const n = (a: ExecutionAction) => at.filter(l => l.action === a).length;
        return (
          <label key={h}>{h}:00
            <small>✓ {n('completed')} · отлож. {n('snoozed')} · проп. {n('skipped')} · сила сегодня {Math.round(s.profile.strength(weekday, h, 'medium', at[0].category) * 100)}%</small>
          </label>
        );
      })}
      {[...s.logs].sort((a, b) => b.timestamp - a.timestamp).slice(0, 8).map(l => (
        <small key={l.id}>{new Date(l.timestamp).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })} · {NAMES[l.action]} · {title(l.taskId)}</small>
      ))}
      <button onClick={s.resetProfile}>Очистить журнал</button>
    </details>
  );
}
