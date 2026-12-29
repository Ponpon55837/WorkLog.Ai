const bare = (text: string): string => text.replace(/[\s\p{P}\p{S}]+/gu, "");

/** The one-line account of the checks, or nothing when it only repeats the checks listed under it. */
export function verificationNote(summary: string | undefined, checks: readonly string[]): string {
  if (!summary) return "";
  const rest = checks
    .map(bare)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((text, check) => text.split(check).join(""), bare(summary));
  return rest ? summary : "";
}
