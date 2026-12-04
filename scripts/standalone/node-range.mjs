/** Node.js built-ins only: the version check runs before the bundled CLI loads, which needs node:sqlite. */

/** Reads `engines.node` as one `>=` bound; a range in any other form, or an unparsable version, counts as satisfied rather than blocking. */
export function satisfiesNodeRange(range, version) {
  const actual = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  const bound = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
  if (!actual || !bound) return true;
  const current = actual.slice(1, 4).map(Number);
  const minimum = [bound[1], bound[2] ?? 0, bound[3] ?? 0].map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== minimum[index]) return current[index] > minimum[index];
  }
  return true;
}
