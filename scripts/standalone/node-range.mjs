/** Node.js built-ins only: the version check runs before the bundled CLI loads, which needs node:sqlite. */

/**
 * Reads a range the project keeps as one `>=MAJOR.MINOR.PATCH` bound (`engines.node`; bootstrap also passes
 * `engines.pnpm`). Any other form throws instead of letting every version through, so a reworded range fails the tests
 * rather than disabling the check.
 */
export function minimumNodeVersion(range) {
  const bound = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(String(range).trim());
  if (!bound) throw new Error(`Version range "${range}" is not one ">=MAJOR.MINOR.PATCH" bound.`);
  return bound.slice(1, 4).join(".");
}

/**
 * An unreadable version counts as too old. As in semver, a prerelease (`24.22.3-rc.1`, a nightly) comes before its
 * release, so one of the minimum itself fails; a prerelease of a later version passes.
 */
export function satisfiesNodeRange(range, version) {
  const minimum = minimumNodeVersion(range).split(".").map(Number);
  const actual = /^v?(\d+)\.(\d+)\.(\d+)(-)?/.exec(String(version).trim());
  if (!actual) return false;
  const current = actual.slice(1, 4).map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== minimum[index]) return current[index] > minimum[index];
  }
  return actual[4] === undefined;
}
