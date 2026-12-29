import { useState } from 'react';
import type { Suggestion } from '../src/types.js';
import { MIN, addDays, toLocal } from '../src/time.js';
import { autoPick } from '../src/store.js';
import { demoData } from './demo.js';
import { useScheduler } from './useScheduler.js';
import { Timeline } from './Timeline.js';
import { Alternatives, SettingsPanel } from './Panels.js';
import { VoiceAdd } from './VoiceAdd.js';
import { TasksPanel } from './TasksPanel.js';
import { ProfilePanel } from './ProfilePanel.js';

export function App() {
  const s = useScheduler(demoData);
  const [offset, setOffset] = useState(0);
  const [alt, setAlt] = useState<Suggestion | null>(null);
  const [light, setLight] = useState(false);
  if (!s.ready) return <main>{s.note || 'Загрузка…'}</main>;

  const tz = s.settings.timeZone;
  const day = addDays(toLocal(s.now, tz).date, offset);
  const ghosts = s.plan.suggestions.filter(x => x.date === day);
  const work = s.settings.workEndMin - s.settings.workStartMin;
  const pct = (list: { start: number; end: number }[]) => Math.min(100,
    list.filter(x => toLocal(x.start, tz).date === day).reduce((n, x) => n + (x.end - x.start) / MIN, 0) / work * 100);
  const busy = pct(s.source.events), planned = pct(Object.values(s.state.blocks)), proposed = pct(ghosts);

  const fill = () => {
    const { mode, semiThreshold } = s.settings;
    const pick = mode === 'suggest' ? s.plan.suggestions : autoPick(mode, s.plan.suggestions, semiThreshold);
    s.run({ type: 'accept', suggestions: pick }, `Добавлено: ${pick.length}. Отменяется одним шагом`);
  };
  const theme = () => {
    document.documentElement.dataset.theme = light ? 'dark' : 'light';
    setLight(!light);
  };

  return (
    <main>
      <header>
        <h1>Smart Reminder</h1>
        <button aria-label="Отменить" disabled={!s.state.undo.length} onClick={s.undo}>↶</button>
        <button aria-label="Вернуть" disabled={!s.state.redo.length} onClick={s.redo}>↷</button>
        <button onClick={theme}>Тема</button>
      </header>
      <div className="panel">
        <div className="bar">
          <i id="barBusy" style={{ width: `${busy}%` }} />
          <i id="barPlan" style={{ width: `${planned}%` }} />
          <i id="barGhost" style={{ width: `${proposed}%` }} />
        </div>
        <small>Занято {Math.round(busy + planned)}% · предложено ещё {Math.round(proposed)}%</small>
        <div className="row" style={{ marginTop: 8 }}>
          {['Сегодня', 'Завтра', 'Послезавтра'].map((n, i) => (
            <button key={n} className={i === offset ? 'on' : ''} onClick={() => { setOffset(i); setAlt(null); }}>{n}</button>
          ))}
          <button id="fill" disabled={!s.plan.suggestions.length} onClick={fill}>
            {s.settings.mode === 'suggest' ? 'Принять весь план' : 'Заполнить окна'}
          </button>
        </div>
        <div id="note" role="status">{s.note}</div>
      </div>
      {s.conflicts.map(c => (
        <div className="panel banner" key={c.id}>{s.state.blocks[c.id].title}: {c.why}</div>
      ))}
      {alt && <Alternatives s={s} of={alt} close={() => setAlt(null)} />}
      <Timeline s={s} day={day} ghosts={ghosts} onReschedule={setAlt} />
      {!ghosts.length && <small className="empty">На этот день предложений нет</small>}
      <VoiceAdd s={s} />
      <TasksPanel s={s} />
      <ProfilePanel s={s} />
      <SettingsPanel s={s} />
    </main>
  );
}
