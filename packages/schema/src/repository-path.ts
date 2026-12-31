/**
 * Relative to the repository, with either separator: not empty, no U+0000, no leading separator, no `..` segment. Any
 * other name is one a write stores (`~tmp/a.ts`, `x:notes/a.ts`, a tab or a leading space), so a read takes it. The one
 * check of a path that is stored or compared with stored ones; this file imports nothing, so the web uses it too.
 */
export function isRepositoryRelativePath(value: string): boolean {
  const path = value.replace(/\\/g, "/");
  return path !== "" && !path.includes("\0") && !path.startsWith("/") && !path.split("/").includes("..");
}
