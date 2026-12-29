import type { Suggestion } from '../src/types.js';
import { MIN, toLocal, toUtc } from '../src/time.js';
import { PX, Slot } from './Slot.js';
import type { Scheduler } from './useScheduler.js';

export function Timeline({ s, day, ghosts, onReschedule }: {
  s: Scheduler; day: string; ghosts: Suggestion[]; onReschedule: (g: Suggestion) => void;
}) {
  const tz = s.settings.timeZone;
  const onDay = <T extends { start: number }>(list: T[]) => list.filter(x => toLocal(x.start, tz).date === day);
  const events = onDay(s.source.events), blocks = onDay(Object.values(s.state.blocks));
  // Диапазон расширяется, если событие выходит за рабочие часы.
  const minutes = [...events, ...blocks].flatMap(x => [toLocal(x.start, tz).minutes, toLocal(x.end, tz).minutes || 1440]);
  const from = Math.floor(Math.min(s.settings.workStartMin, ...minutes) / 60);
  const to = Math.ceil(Math.max(s.settings.workEndMin, ...minutes) / 60);
  const origin = toUtc(day, from * 60, tz);
  const common = { origin, tz };

  return (
    <div id="timeline" style={{ height: (to - from) * 60 * PX }}>
      {Array.from({ length: to - from + 1 }, (_, i) => (
        <div className="hour" key={i} style={{ top: i * 60 * PX }}>{from + i}:00</div>
      ))}
      {events.map(e => <Slot key={e.id} {...common} {...e} kind="event" />)}
      {blocks.map(b => {
        // В короткой карточке подписи не помещаются: значки с подсказками.
        const short = b.end - b.start < 40 * MIN;
        const label = (icon: string, text: string) => ({ 'aria-label': text, title: text, children: short ? icon : text });
        return <Slot key={b.id} {...common} start={b.start} end={b.end} title={b.title}
          kind={b.pinned ? 'block pinned' : 'block'} hint={b.pinned ? 'закреплено' : undefined}
          onDrop={b.pinned ? undefined : start => s.run({ type: 'move', id: b.id, start }, 'Перенесено')}>
          <button onClick={() => s.run({ type: 'complete', taskId: b.taskId }, 'Выполнено')} {...label('✓', 'Готово')} />
          {!b.pinned && <button onClick={() => s.snooze(b.id)} {...label('»', 'Отложить')} />}
          {!b.pinned && <button onClick={() => s.run({ type: 'skip', taskId: b.taskId }, 'Пропущено до завтра')} {...label('⊘', 'Пропустить')} />}
          <button aria-label={b.pinned ? 'Открепить' : 'Закрепить'} title={b.pinned ? 'Открепить' : 'Закрепить'} onClick={() => s.run({ type: 'pin', id: b.id, pinned: !b.pinned })}>{b.pinned ? '◆' : '◇'}</button>
          {!b.pinned && <button aria-label="Убрать" title="Убрать из расписания" onClick={() => s.run({ type: 'remove', id: b.id })}>✕</button>}
        </Slot>;
      })}
      {ghosts.map(g => (
        <Slot key={g.id} {...common} start={g.start} end={g.end} title={g.title} kind="ghost" hint={g.reason}
          onDrop={start => s.run({ type: 'accept', manual: true, suggestions: [{ ...g, start, end: start + g.end - g.start }] }, 'Перенесено и принято')}>
          <button className="primary" onClick={() => s.run({ type: 'accept', suggestions: [g] }, 'Принято')}>Принять</button>
          <button onClick={() => onReschedule(g)}>Перенести</button>
          <button onClick={() => s.run({ type: 'dismiss', suggestion: g }, 'Скрыто на этот день')}>Скрыть</button>
        </Slot>
      ))}
    </div>
  );
}
