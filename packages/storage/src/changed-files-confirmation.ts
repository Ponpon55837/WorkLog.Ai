/**
 * `isChangedFilesMetadataConfirmed` as SQL over two expressions (the list and the confirmed flag): 1 or 0, never NULL.
 * O(f), f the list's entries.
 */
export function changedFilesConfirmedSql(json: string, confirmed: string): string {
  return `CASE WHEN json_valid(${json}) THEN CASE WHEN json_type(${json}) = 'array'
    THEN NOT EXISTS (SELECT 1 FROM json_each(${json}) WHERE type <> 'text')
      AND (json_array_length(${json}) > 0 OR ${confirmed} IS 1)
    ELSE 0 END ELSE 0 END`;
}

export function isChangedFilesMetadataConfirmed(value: string | null, confirmed: number | undefined): boolean {
  try {
    const parsed: unknown = JSON.parse(value ?? "null");
    return (
      Array.isArray(parsed) &&
      parsed.every((item) => typeof item === "string") &&
      (parsed.length > 0 || confirmed === 1)
    );
  } catch {
    return false;
  }
}
