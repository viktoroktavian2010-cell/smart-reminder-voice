import type { BusyEvent, Mode, Suggestion } from '../src/types.js';
import { plan } from '../src/planner.js';
import { hm } from './Slot.js';
import type { Scheduler } from './useScheduler.js';

export function Alternatives({ s, of, close }: { s: Scheduler; of: Suggestion; close: () => void }) {
  const list: Suggestion[] = [];
  const taken: BusyEvent[] = [{ id: 'x', title: '', start: of.start, end: of.end }];
  while (list.length < 3) {
    const next = plan({
      now: s.now, settings: s.settings, profile: s.profile, dismissed: s.state.dismissed,
      tasks: s.tasks.filter(t => t.id === of.taskId),
      events: s.source.events.concat(taken), blocks: Object.values(s.state.blocks),
    }).suggestions[0];
    if (!next) break;
    list.push(next);
    taken.push({ id: `x${list.length}`, title: '', start: next.start, end: next.end });
  }
  return (
    <div className="panel" id="alt">
      <b>Другое время: {of.title}</b>
      {list.map(x => (
        <button key={x.id} onClick={() => { s.run({ type: 'accept', manual: true, suggestions: [x] }, 'Принято'); close(); }}>
          {x.date.slice(8)}.{x.date.slice(5, 7)} в {hm(x.start, s.settings.timeZone)} · {x.reason}
        </button>
      ))}
      {!list.length && <small>Других подходящих окон нет</small>}
      <button onClick={close}>Закрыть</button>
    </div>
  );
}

export function SettingsPanel({ s }: { s: Scheduler }) {
  const select = (label: string, key: 'minWindowMin' | 'bufferMin' | 'maxAutoPerDay', options: number[]) => (
    <label>{label}
      <select value={s.settings[key]} onChange={e => s.update({ [key]: +e.target.value })}>
        {options.map(o => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
  return (
    <details className="panel">
      <summary>Настройки и приватность</summary>
      <label>Режим
        <select value={s.settings.mode} onChange={e => s.update({ mode: e.target.value as Mode })}>
          <option value="suggest">Только подсказки</option>
          <option value="semi">Полуавтомат</option>
          <option value="auto">Автозаполнение</option>
        </select>
      </label>
      {select('Минимальное окно, мин', 'minWindowMin', [15, 30, 45])}
      {select('Буфер, мин', 'bufferMin', [5, 10, 15])}
      {select('Задач в день', 'maxAutoPerDay', [3, 5, 8])}
      <label>Планировать выходные
        <input type="checkbox" checked={s.settings.includeWeekends} onChange={e => s.update({ includeWeekends: e.target.checked })} />
      </label>
      {'Notification' in window && <button onClick={() => void Notification.requestPermission()}>Разрешить уведомления</button>}
      <small>Уведомления приходят, только пока приложение открыто. Аналитика привычек не покидает устройство.</small>
    </details>
  );
}
