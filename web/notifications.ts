import type { Alarm, NotificationAdapter } from '../src/notifications.js';

/**
 * Браузер не умеет надёжно запускать локальные уведомления при закрытой вкладке.
 * Этот адаптер работает, пока приложение открыто. Для закрытого приложения нужен
 * Web Push с сервера или нативная оболочка (Capacitor) со своим адаптером.
 */
export function inPageAlarms(): NotificationAdapter {
  const timers = new Map<string, { alarm: Alarm; handle: ReturnType<typeof setTimeout> }>();
  const cancel = async (id: string) => { clearTimeout(timers.get(id)?.handle); timers.delete(id); };
  return {
    pending: async () => [...timers.values()].map(t => t.alarm),
    cancel,
    async schedule(alarm) {
      await cancel(alarm.id);
      const handle = setTimeout(async () => {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) await reg.showNotification(alarm.title, { tag: alarm.id });
        else new Notification(alarm.title, { tag: alarm.id });
      }, Math.max(0, alarm.fireAt - Date.now()));
      timers.set(alarm.id, { alarm, handle });
    },
  };
}
