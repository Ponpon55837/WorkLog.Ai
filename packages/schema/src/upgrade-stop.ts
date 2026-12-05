import { z } from "zod";

/**
 * What a database upgrade that stopped left behind, as storage found it: the file is as before the upgrade, could not be
 * shown to be, or already holds the new version; and whether a pre-upgrade backup from this attempt is on disk. Enum
 * values only, so it may leave the process (no path, size or text); every message about the stop is built from it.
 */
export const upgradeStopSchema = z.strictObject({
  database: z.enum(["unchanged", "unconfirmed", "upgraded"]),
  backup: z.enum(["none", "kept"]),
});

export type UpgradeStop = z.infer<typeof upgradeStopSchema>;
