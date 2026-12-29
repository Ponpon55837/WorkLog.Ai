/** `table`'s own entry for a stored name, else `fallback`: an imported name may be any text, a prototype's key included. */
export function ownEntry<T>(table: Readonly<Record<string, T>>, name: string, fallback: T): T {
  return Object.hasOwn(table, name) ? (table[name] as T) : fallback;
}
