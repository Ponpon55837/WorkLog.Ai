/*
 * Waiting for another process's upgrade (#659). The write lock does not say what its holder does, so an upgrade
 * announces itself (`announceUpgrade`) and only a wait for one is longer than a wait for the lock.
 */
import type { DatabaseSync } from "node:sqlite";
import { DatabaseInitializationError } from "./database-connection.js";
import { announceUpgrade } from "./database-open.js";

/**
 * An upgrade was measured at 0.8 ms a record (80 s for 100,000), so this covers 750,000 records, or 100,000 on a disk 7.5
 * times slower. One that dies gives its hold back at once: only one that hangs is waited for this long.
 */
const UPGRADE_WAIT_MS = 10 * 60_000;
const UPGRADING_MESSAGE =
  "另一個 Work Intelligence 程序正在升級這個資料庫，還沒有完成。請等它完成後再試；資料越多，升級需要的時間越長。";

/**
 * The hold (U) this process upgrades under, once no other process has it; `DATABASE_BUSY` that says an upgrade runs when
 * `timeoutMs` passes first. On a connection that has the exclusive lock already it is only tried: the next upgrade in
 * line has the hold and waits for that lock, so waiting for it would be a cycle.
 */
export function waitForUpgrade(
  databasePath: string,
  hasExclusiveLock: boolean,
  timeoutMs = UPGRADE_WAIT_MS,
): DatabaseSync | undefined {
  try {
    return announceUpgrade(databasePath, hasExclusiveLock ? 0 : timeoutMs);
  } catch (error) {
    if (hasExclusiveLock) return undefined;
    throw new DatabaseInitializationError("DATABASE_BUSY", UPGRADING_MESSAGE, {
      cause: error,
      upgrade: { database: "unchanged", backup: "none" },
    });
  }
}
