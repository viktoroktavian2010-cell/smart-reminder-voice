import { useState } from 'react';
import type { Task } from '../src/types.js';
import type { Scheduler } from './useScheduler.js';

function Editor({ s, base, close }: { s: Scheduler; base: Task; close: () => void }) {
  // base зафиксирован при открытии формы: по нему видно, что изменил именно этот пользователь.
  const [seen] = useState(base);
  const [title, setTitle] = useState(seen.title);
  const [durationMin, setDuration] = useState(seen.durationMin);
  const [priority, setPriority] = useState(seen.priority);
  return (
    <form className="editor" onSubmit={e => {
      e.preventDefault();
      if (!title.trim() || !(durationMin >= 5)) return;
      s.run({ type: 'editTask', base: seen, patch: { title: title.trim(), durationMin, priority }, editedAt: Date.now() }, 'Сохранено');
      close();
    }}>
      <label>Название<input name="title" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>Минут<input name="duration" type="number" min={5} step={5} value={durationMin} onChange={e => setDuration(+e.target.value)} /></label>
      <label>Приоритет
        <select name="priority" value={priority} onChange={e => setPriority(+e.target.value as Task['priority'])}>
          {[1, 2, 3, 4].map(p => <option key={p}>{p}</option>)}
        </select>
      </label>
      <div className="row"><button className="primary">Сохранить</button><button type="button" onClick={close}>Отмена</button></div>
    </form>
  );
}

export function TasksPanel({ s }: { s: Scheduler }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <details className="panel" id="tasks">
      <summary>Задачи</summary>
      {s.tasks.map(t => (
        <div className="task" key={t.id} data-id={t.id}>
          <div className="row">
            <span className={t.done ? 'done' : ''}>{t.title}<small>{t.durationMin} мин · приоритет {t.priority}{t.tags?.map(x => ` #${x}`)}</small></span>
            {t.done
              ? <button onClick={() => s.run({ type: 'uncomplete', taskId: t.id }, 'Возвращено в задачи')}>Вернуть</button>
              : <>
                <button onClick={() => s.run({ type: 'complete', taskId: t.id }, 'Выполнено')}>Готово</button>
                <button onClick={() => s.run({ type: 'skip', taskId: t.id }, 'Пропущено до завтра')}>Пропустить</button>
                <button onClick={() => setEditing(t.id)}>Изменить</button>
              </>}
            <button onClick={() => s.run({ type: 'deleteTask', taskId: t.id }, 'Удалено')}>Удалить</button>
          </div>
          {editing === t.id && <Editor s={s} base={t} close={() => setEditing(null)} />}
        </div>
      ))}
    </details>
  );
}
