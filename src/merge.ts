// Политика конфликтов: трёхстороннее слияние по полям, для общих полей Last-Write-Wins.
export interface Stamp { updatedAt: number; clientId: string; }

export const newer = (a: Stamp, b: Stamp) =>
  a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.clientId > b.clientId;

const stable = (v: unknown): string => v && typeof v === 'object'
  ? JSON.stringify(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)))
  : JSON.stringify(v ?? null);
export const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** base: что видел пользователь; theirs: что в БД сейчас; mine: что он хочет изменить. */
export function merge<T extends object>(base: T, theirs: T, mine: Partial<T>, my: Stamp, their: Stamp) {
  const value = { ...theirs };
  const lost: string[] = [], overridden: string[] = [];
  for (const key of Object.keys(mine) as (keyof T & string)[]) {
    if (same(mine[key], base[key])) continue;              // поле я не менял
    const contested = !same(theirs[key], base[key]) && !same(theirs[key], mine[key]);
    if (contested && !newer(my, their)) { lost.push(key); continue; }
    if (contested) overridden.push(key);
    value[key] = mine[key] as T[typeof key];
  }
  return { value, lost, overridden };
}
