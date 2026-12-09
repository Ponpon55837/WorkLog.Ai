/** SQLite's BINARY order on TEXT: the UTF-8 bytes, compared lexicographically. */
export function compareSqlText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}
