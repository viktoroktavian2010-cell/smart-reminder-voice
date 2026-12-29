import { useState, type ReactNode, type PointerEvent } from 'react';
import { MIN, toLocal } from '../src/time.js';

export const PX = 1.7; // пикселей на минуту
export const hm = (t: number, tz: string) => {
  const m = toLocal(t, tz).minutes;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

interface Props {
  start: number; end: number; origin: number; tz: string;
  kind: 'event' | 'block' | 'block pinned' | 'ghost';
  title: string; hint?: string; children?: ReactNode;
  onDrop?: (start: number) => void;
}

export function Slot({ start, end, origin, tz, kind, title, hint, children, onDrop }: Props) {
  const [drag, setDrag] = useState<{ y: number; dy: number } | null>(null);
  const compact = (end - start) / MIN < 40;
  const handlers = onDrop && {
    onPointerDown: (e: PointerEvent) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ y: e.clientY, dy: 0 }); },
    onPointerMove: (e: PointerEvent) => drag && setDrag({ ...drag, dy: e.clientY - drag.y }),
    onPointerCancel: () => setDrag(null),
    onPointerUp: (e: PointerEvent) => {
      if (!drag) return;
      const step = Math.round((e.clientY - drag.y) / PX / 5) * 5;
      setDrag(null);
      if (step) onDrop(start + step * MIN);
    },
  };
  return (
    <div className={`card ${kind}${compact ? ' compact' : ''}${onDrop ? ' draggable' : ''}`}
      style={{ top: (start - origin) / MIN * PX, height: (end - start) / MIN * PX - 2, transform: drag ? `translateY(${drag.dy}px)` : undefined }}>
      <div className="text" {...handlers}>
        <b>{title}</b>
        <small>{hm(start, tz)}–{hm(end, tz)}{hint ? ` · ${hint}` : ''}</small>
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  );
}
