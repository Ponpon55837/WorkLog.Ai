import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { largeTransactionScenario, MIB } from "../../packages/storage/bench/lib/wal-limit.mjs";
import { WAL_SIZE_LIMIT_BYTES } from "../../packages/storage/src/database-connection.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #672, the fast variant: a transaction a little over the limit instead of 1 GiB, with the same two processes. The
 * 1 GiB acceptance and the routine-transaction derivation run in packages/storage/bench/wal-limit.bench.mjs.
 */

const BIG_MIB = WAL_SIZE_LIMIT_BYTES / MIB + 24;
const directory = makeTemporaryDirectory("work-intelligence-wal-limit-");

describe("WAL size limit after a large transaction", () => {
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("sets the limit on every store connection, writable or existing-only", () => {
    const path = join(directory, "setting.sqlite");
    const created = new WorkIntelligenceStore(path);
    const existing = new WorkIntelligenceStore(path, {
      mode: "existing",
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
    });
    try {
      for (const store of [created, existing])
        expect(store.databaseHandle.prepare("PRAGMA journal_size_limit").get()).toEqual({
          journal_size_limit: WAL_SIZE_LIMIT_BYTES,
        });
    } finally {
      existing.close();
      created.close();
    }
  });

  it("the next write leaves the WAL within the limit while another process only has the file open", async () => {
    const result = await largeTransactionScenario({
      Store: WorkIntelligenceStore,
      directory,
      bigMiB: BIG_MIB,
      limitBytes: WAL_SIZE_LIMIT_BYTES,
      peerHolds: false,
    });
    expect(result.walAfterLargeMiB).toBeGreaterThan(BIG_MIB);
    expect(result.checkpointAfterLarge.backfilledFrames).toBe(result.checkpointAfterLarge.totalFrames);
    expect(result.writes.map((write) => write.label)).toEqual(["first write"]);
    expect(result.walJudgedMiB * MIB).toBeLessThanOrEqual(WAL_SIZE_LIMIT_BYTES);
    expect(result.busy).toBe(0);
  });

  it("the second write after a held snapshot is released leaves the WAL within the limit", async () => {
    const result = await largeTransactionScenario({
      Store: WorkIntelligenceStore,
      directory,
      bigMiB: BIG_MIB,
      limitBytes: WAL_SIZE_LIMIT_BYTES,
      peerHolds: true,
    });
    // While the snapshot is held the checkpoint cannot copy the frames back, so nothing may shrink the file.
    expect(result.checkpointAfterLarge.backfilledFrames).toBeLessThan(result.checkpointAfterLarge.totalFrames);
    expect(result.writes[0]!.walMiB).toBeGreaterThan(BIG_MIB);
    expect(result.checkpointAfterRelease!.backfilledFrames).toBe(result.checkpointAfterRelease!.totalFrames);
    expect(result.writes.at(-1)!.walMiB * MIB).toBeLessThanOrEqual(WAL_SIZE_LIMIT_BYTES);
    expect(result.busy).toBe(0);
  });

  it("without the limit the same writes leave the WAL at the large transaction's size", async () => {
    const result = await largeTransactionScenario({
      Store: WorkIntelligenceStore,
      directory,
      bigMiB: BIG_MIB,
      limitBytes: WAL_SIZE_LIMIT_BYTES,
      peerHolds: false,
      writerLimit: -1,
    });
    expect(result.journalSizeLimit).toBe(-1);
    expect(result.walJudgedMiB).toBeGreaterThan(BIG_MIB);
    expect(result.withinLimit).toBe(false);
  });
});
