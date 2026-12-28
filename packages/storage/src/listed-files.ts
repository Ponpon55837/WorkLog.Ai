/*
 * The files a Session lists, found by a segment of their path without working out the key of each:
 *   a segment has to be one of the path's => the key of the path holds its text => the folded list does
 * since `normalizePath` only cuts the ends off a key, which `pathKey` leaves as it is.
 */
import { pathKey } from "@work-intelligence/core";

/** One stored list of changed files. */
export interface ListedFiles {
  /** The whole list as one path key. Absent where an escape may hide a file's text, and then nothing is ruled out. */
  readonly folded?: string;
  /** Each file as `folded` holds it, else as stored; read at the first use. None for a text that is no list. */
  readonly files: () => readonly string[];
}

/** Each file as stored; none for a text that is no list. */
export function filesIn(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((file): file is string => typeof file === "string") : [];
  } catch {
    return [];
  }
}

/**
 * `folded` holds the key of each file, since `pathKey` maps every segment by itself and neither a quote nor a comma
 * composes with what is beside it.
 */
export function listedFiles(json: string): ListedFiles {
  const folded = json.includes("\\") ? undefined : pathKey(json);
  let files: string[] | undefined;
  return { ...(folded === undefined ? {} : { folded }), files: () => (files ??= filesIn(folded ?? json)) };
}

/** The files that may have one of `segments`, each as a path key holds it; no file is read where the text has none. */
export function filesHolding({ folded, files }: ListedFiles, segments: readonly string[]): string[] {
  if (folded === undefined) return [...files()];
  const found = segments.filter((segment) => folded.includes(segment));
  return found.length === 0 ? [] : files().filter((file) => found.some((segment) => file.includes(segment)));
}
