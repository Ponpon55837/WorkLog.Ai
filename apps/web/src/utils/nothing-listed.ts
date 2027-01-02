export function nothingListed(list: { rows: number; read: boolean; error?: unknown }): boolean {
  return list.read && !list.error && list.rows === 0;
}
