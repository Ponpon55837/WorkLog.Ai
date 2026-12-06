import { SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";

/**
 * Schema versions tests start an upgrade from, each named for what it exercises. None follows the latest version: a
 * test pinned to "the version before the latest" drills whatever migration was added last, which after a small index
 * migration is a millisecond step and no longer the upgrade the test was written for.
 */

/** The schema the last release (1.7.x) ships; `tests/fixtures/upgrade/schema-46.sqlite` is a real file of it. */
export const LAST_RELEASED_SCHEMA_VERSION = 46;

/**
 * The schema interruption drills (kills, a full disk, concurrent opens) upgrade from: upgrading it runs
 * `EXERCISED_MIGRATION`, which rewrites every stored time and so writes the largest WAL of the 1.8 migrations.
 */
export const INTERRUPTED_UPGRADE_FROM = 56;
export const EXERCISED_MIGRATION = 57;
/**
 * The WAL the drill's upgrade must reach on `createOldSchemaDatabase`'s fixture, checked by
 * `tests/storage/interrupted-upgrade-drill.test.ts`. Upgrading from 56 writes about 350 KB; from 57 (58 to 61, of which
 * 59 rebuilds the Evidence table) about 54 KB, which fits in the space the full-disk test leaves and so stops failing.
 */
export const MIN_INTERRUPTED_UPGRADE_WAL_BYTES = 200_000;

/** The migrations an upgrade from `from` applies, in the order it applies them; numbers may skip. */
export function migrationsAfter(from: number): number[] {
  if (!SCHEMA_MIGRATION_VERSIONS.includes(from)) throw new RangeError(`No schema migration ${from}.`);
  return SCHEMA_MIGRATION_VERSIONS.filter((version) => version > from);
}
