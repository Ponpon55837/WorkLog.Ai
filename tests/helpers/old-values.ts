// Values an older version stored and a file's reading writes another way: each a statement for a database of its schema.
/** Any text of a token's shape, which masking hides. */
const TOKEN = `ghp_${"aB3dE5gH7jK9mN1pQ3sT".repeat(2).slice(0, 36)}`;

/** Those a schema after 1.7 (46) still takes. */
export const OLD_VALUES = {
  "a branch Git refuses": "UPDATE sessions SET git_branch = 'bad..branch'",
  "an empty branch": "UPDATE sessions SET git_branch = ''",
  "an empty commit": "UPDATE sessions SET commit_sha = ''",
  "a commit of too few digits": "UPDATE sessions SET commit_sha = 'abc12'",
  "a commit that is no hex": "UPDATE sessions SET commit_sha = 'not-a-commit'",
  "a commit in upper case": "UPDATE sessions SET commit_sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'",
  "a document with spaces": "UPDATE sessions SET work_summary_json = json_pretty(work_summary_json)",
  "a list with spaces": "UPDATE sessions SET changed_files_json = json_pretty(changed_files_json)",
  "a JSON null": "UPDATE sessions SET verification_json = 'null'",
  "a token in a text": `UPDATE sessions SET summary = summary || ' ${TOKEN}'`,
  "a token in a document": `UPDATE knowledge SET body = body || ' ${TOKEN}'`,
} as const;

/** Times in a spelling only 1.7 (schema 46) and before took. */
export const OLD_TIMES = {
  "a time with an offset": "UPDATE sessions SET completed_at = replace(completed_at, 'Z', '+00:00')",
  "a time without milliseconds":
    "UPDATE sessions SET completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', completed_at), started_at = strftime('%Y-%m-%dT%H:%M:%SZ', started_at)",
} as const;
