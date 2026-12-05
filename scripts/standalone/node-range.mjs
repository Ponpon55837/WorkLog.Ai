/** Node.js built-ins only: the version check runs before the bundled CLI loads, which needs node:sqlite. */

/**
 * Reads `engines.node`, which the project keeps as one `>=MAJOR.MINOR.PATCH` bound. Any other form throws instead of
 * letting every Node.js through, so a reworded range fails the tests rather than disabling the check.
 */
export function minimumNodeVersion(range) {
  const bound = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(String(range).trim());
  if (!bound) throw new Error(`engines.node "${range}" is not one ">=MAJOR.MINOR.PATCH" bound.`);
  return bound.slice(1, 4).join(".");
}

/** An unreadable version counts as too old. */
export function satisfiesNodeRange(range, version) {
  const minimum = minimumNodeVersion(range).split(".").map(Number);
  const actual = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  if (!actual) return false;
  const current = actual.slice(1, 4).map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== minimum[index]) return current[index] > minimum[index];
  }
  return true;
}
