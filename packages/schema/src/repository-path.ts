import { z } from "zod";

/** The longest path of a changed file, on every write that stores one and every read that takes one. */
export const REPOSITORY_PATH_MAX_LENGTH = 1_000;

/**
 * Relative to the repository, with either separator: not empty, no U+0000, no leading separator, no `..` segment. Any
 * other name is one a write stores (`~tmp/a.ts`, `x:notes/a.ts`, a tab or a leading space), so a read takes it.
 */
export function isRepositoryRelativePath(value: string): boolean {
  const path = value.replace(/\\/g, "/");
  return path !== "" && !path.includes("\0") && !path.startsWith("/") && !path.split("/").includes("..");
}

/** A path as a record holds it, which a read answers and takes back unchanged: never trimmed. */
export const repositoryPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_PATH_MAX_LENGTH)
  .refine(isRepositoryRelativePath, "Paths must be repository-relative, without '..' segments.");
