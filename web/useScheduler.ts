import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, type BusyEvent, type Settings, type Task } from '../src/types.js';
import { plan } from '../src/planner.js';
import { buildProfile } from '../src/profile.js';
import { toHistory } from '../src/log.js';
import {
  changeTimeZone, dispatch, emptyState, findConflicts, redo, undo,
  type Command, type Ctx, type Result, type State,
} from '../src/store.js';
import { reconcile } from '../src/notifications.js';
import { clearLogs, execute, load, openDb, seedTasks, type Snapshot, type StampOf } from './idb.js';
import { sync, tabChannel } from './sync.js';
import { inPageAlarms } from './notifications.js';

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const SETTINGS_KEY = 'sr-settings';
function savedSettings(): Settings {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}'); } catch { /* хранилище недоступно */ }
  return { ...DEFAULT_SETTINGS, ...saved, timeZone: deviceZone() };
}
const syncUrl: string | undefined = import.meta.env?.VITE_SYNC_URL;

export function useScheduler(data: (now: number, tz: string) => { tasks: Task[]; events: BusyEvent[] }) {
  const [now, setNow] = useState(() => Date.now());
  const [settings, setSettings] = useState(savedSettings);
  const [snap, setSnap] = useState<Snapshot>({ state: emptyState(), versions: {}, logs: [], rev: 0 });
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState('');
  const db = useRef<IDBDatabase | null>(null);
  const latest = useRef(snap);
  const queue = useRef(Promise.resolve());
  const channel = useRef<ReturnType<typeof tabChannel> | null>(null);
  const [clientId] = useState(() => globalThis.crypto.randomUUID());
  const [alarms] = useState(inPageAlarms);
  const [source] = useState(() => data(Date.now(), deviceZone()));

  const show = useCallback((s: Snapshot) => { latest.current = s; setSnap(s); }, []);
  const enqueue = useCallback((job: () => Promise<void>) => {
    queue.current = queue.current.then(job).catch(e => setNote('Не сохранено: ' + (e as Error).message));
  }, []);

  useEffect(() => {
    let alive = true;
    const refresh = () => enqueue(async () => { if (db.current) show(await load(db.current)); });
    const open = async () => {
      try {
        const d = await openDb('smart-reminder', {
          onBlocked: () => setNote('Обновление базы ждёт: закройте другие вкладки приложения'),
          onVersionChange: () => { db.current = null; setReady(false); setNote('Приложение обновилось, перезагрузите вкладку'); },
        });
        if (!alive) return d.close();
        await seedTasks(d, source.tasks);
        db.current = d;
        show(await load(d));
        setNote('');
      } catch {
        // Без IndexedDB работаем в памяти.
        const state = emptyState();
        for (const t of source.tasks) state.tasks[t.id] = t;
        show({ state, versions: {}, logs: [], rev: 0 });
        setNote('Хранилище недоступно: изменения не сохранятся');
      }
      if (alive) setReady(true);
    };
    void open();
    channel.current = tabChannel(refresh);
    const tick = () => {
      setNow(Date.now());
      setSettings(s => (s.timeZone === deviceZone() ? s : { ...s, timeZone: deviceZone() }));
      if (db.current) void sync(db.current, syncUrl);
    };
    const onSettings = (e: StorageEvent) => { if (e.key === SETTINGS_KEY) setSettings(savedSettings()); };
    const timer = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    addEventListener('online', tick);
    addEventListener('storage', onSettings);
    return () => {
      alive = false; clearInterval(timer); channel.current?.close(); db.current?.close(); db.current = null;
      document.removeEventListener('visibilitychange', tick); removeEventListener('online', tick); removeEventListener('storage', onSettings);
    };
  }, [show, enqueue, source]);

  const context = (stampOf?: StampOf): Ctx => ({ now: Date.now(), events: source.events, settings, clientId, stampOf });

  const apply = (make: (state: State, ctx: Ctx) => Result, message = '') => enqueue(async () => {
    let result: Result, next: Snapshot;
    if (db.current) {
      ({ result, snapshot: next } = await execute(db.current, { clientId, now: Date.now() }, (s, stampOf) => make(s, context(stampOf))));
    } else {
      result = make(latest.current.state, context());
      next = result.ok ? { ...latest.current, state: result.state, logs: [...latest.current.logs, ...(result.logs ?? [])] } : latest.current;
    }
    show(next);
    if (!result.ok) return setNote('Не получилось: ' + result.error);
    setNote(result.note ?? message);
    channel.current?.notify();
    if (db.current) void sync(db.current, syncUrl);
  });

  const state = snap.state;

  useEffect(() => {
    if (!ready || !Object.values(state.blocks).some(b => b.anchor === 'floating' && b.timeZone !== settings.timeZone && b.start > Date.now())) return;
    apply((s, ctx) => {
      const r = changeTimeZone(s, settings.timeZone, ctx);
      return { ok: true, state: r.changes.length ? r.state : s, changes: r.changes };
    }, 'Часовой пояс изменён, слоты пересчитаны');
  }, [ready, settings.timeZone, state.blocks]);

  useEffect(() => {
    if (ready) void reconcile(alarms, Object.values(state.blocks), Date.now(), settings);
  }, [ready, state.blocks, settings, alarms]);

  // Профиль строится из реального журнала и влияет на предложения и режимы semi/auto.
  const profile = useMemo(() => buildProfile(toHistory(snap.logs), now), [snap.logs, now]);
  const tasks = useMemo(() => Object.values(state.tasks).filter(t => !t.deleted), [state.tasks]);
  const result = useMemo(() => plan({
    now, tasks, events: source.events, blocks: Object.values(state.blocks),
    settings, profile, dismissed: state.dismissed,
  }), [now, tasks, source, state, settings, profile]);

  const run = (c: Command, message?: string) => apply((s, ctx) => dispatch(s, c, ctx), message);

  return {
    now, ready, note, settings, state, tasks, source, profile, logs: snap.logs,
    plan: result,
    conflicts: findConflicts(state, { now, events: source.events, settings }),
    run,
    // Отменяем именно тот шаг, который пользователь видел.
    undo: () => { const id = state.undo.at(-1)?.id; apply((s, ctx) => undo(s, ctx, id), 'Отменено'); },
    redo: () => { const id = state.redo.at(-1)?.id; apply((s, ctx) => redo(s, ctx, id), 'Возвращено'); },
    /** «Отложить»: следующий подходящий слот после текущего. */
    snooze: (blockId: string) => {
      const b = state.blocks[blockId];
      const next = b && plan({
        now, settings, profile, tasks: tasks.filter(t => t.id === b.taskId).map(t => ({ ...t, notBefore: b.end })),
        events: source.events, blocks: Object.values(state.blocks).filter(x => x.id !== blockId),
      }).suggestions[0];
      if (!next) return setNote('Нет другого подходящего окна');
      run({ type: 'move', id: blockId, start: next.start }, 'Отложено');
    },
    resetProfile: () => enqueue(async () => {
      if (db.current) { await clearLogs(db.current); show(await load(db.current)); channel.current?.notify(); }
      setNote('Журнал очищен, профиль вернулся к шаблону');
    }),
    update: (patch: Partial<Settings>) => setSettings(s => {
      const next = { ...s, ...patch };
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch { /* не критично */ }
      return next;
    }),
  };
}
export type Scheduler = ReturnType<typeof useScheduler>;
