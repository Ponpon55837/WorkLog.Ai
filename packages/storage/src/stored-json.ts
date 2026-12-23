/** Readers of stored JSON columns. Nothing here may import zod: the backup worker loads it on its own. */

export function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) {
    return fallback;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** The column has no CHECK constraint, so a legacy row may hold malformed JSON or non-string entries. */
export function parseChangedFiles(json: string | null | undefined): string[] {
  const parsed = parseJson<unknown>(json ?? null, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.every((file) => typeof file === "string")
    ? (parsed as string[])
    : parsed.filter((file): file is string => typeof file === "string");
}
