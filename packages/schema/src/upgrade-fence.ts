import { z } from "zod";

/*
 * The upgrade fence (M-1, B32 round 3). The App records each upgrade run in its operations journal before the child that
 * runs it can write: an id that is not the child's secret `runId`, the database it upgrades, and whether start-up
 * recovery revoked it. The child, once it holds the database's write lock and before it migrates, reads the journal and
 * goes on only while its run is recorded and not revoked. Recovery revokes the run before it reads the version under the
 * same lock, so either the child got the lock first (recovery waits for its COMMIT and reads the new version) or recovery
 * revoked first (the child sees it and rolls back). No process liveness and no time window decide anything.
 */

const UPGRADE_RUN_ID = /^[A-Za-z0-9_-]{22,128}$/;

export const upgradeRunIdSchema = z.string().regex(UPGRADE_RUN_ID);

/** One upgrade run as the journal records it, next to `migrationStarted`. */
export const upgradeRunSchema = z.strictObject({
  id: upgradeRunIdSchema,
  /** The file this run upgrades, which recovery reads: for a database switch it is not the settings' database. */
  databasePath: z.string().min(1).max(4096),
  revoked: z.boolean(),
});

export type UpgradeRun = z.infer<typeof upgradeRunSchema>;

/** Only the part of the journal file the fence needs; the App's own schema reads the rest. */
const fenceJournalSchema = z.object({
  records: z.array(z.object({ upgradeRun: z.object({ id: z.string(), revoked: z.boolean() }).nullable().optional() })),
});

/**
 * True only when the journal text records run `id` and has not revoked it. Anything else, a journal that is missing,
 * unreadable or set aside, or a run it does not name, means no: the child does not migrate.
 */
export function upgradeRunAllowed(journalText: string | undefined, id: string): boolean {
  if (journalText === undefined) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(journalText);
  } catch {
    return false;
  }
  const journal = fenceJournalSchema.safeParse(parsed);
  if (!journal.success) return false;
  const runs = journal.data.records.flatMap((record) => (record.upgradeRun?.id === id ? [record.upgradeRun] : []));
  return runs.length > 0 && runs.every((run) => !run.revoked);
}
