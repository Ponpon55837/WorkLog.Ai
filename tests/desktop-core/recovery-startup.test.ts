/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { describe, expect, it } from "vitest";
import { recoverAtStartup } from "../../apps/desktop/src/main/recovery-startup.js";
import { ShellState } from "../../apps/desktop/src/main/state.js";
import {
  COPY_PATH_DETAIL,
  InMemoryOperationJournalStore,
  OperationJournal,
  type DesktopSettingsV1,
} from "../../packages/desktop-core/src/index.js";
import { DB_A, DB_B, makeClock } from "./operations-helpers.js";

const RUN = { id: "synthetic-upgrade-run-0123456789-copy", databasePath: DB_B.realPath };

function settingsOn(databasePath: string): DesktopSettingsV1 {
  return {
    configVersion: 1,
    installId: "synthetic-install",
    desired: { databasePath, port: 43_100, launchAtLogin: false, backupDirectory: "/synthetic/backups" },
    active: { databaseIdentity: DB_A, port: 43_100, runtimeVersion: "9.9.9", serviceOwner: "desktop" },
  } as unknown as DesktopSettingsV1;
}

/**
 * The journal "copy to local disk and switch" leaves when the App dies while the copy B upgrades: the copy's own record
 * (its path in the details) and the managed change-db start on B, which recorded its upgrade run.
 */
async function copyToLocalJournal(): Promise<OperationJournal> {
  const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
  await journal.begin({
    operationId: "op-copy",
    kind: "change-db",
    previousOwner: "MANAGED",
    details: { [COPY_PATH_DETAIL]: DB_B.realPath },
  });
  await journal.begin({
    operationId: "op-switch",
    kind: "change-db",
    previousOwner: "MANAGED",
    selectedDb: DB_B,
    schemaVersionAtStart: null,
  });
  for (const phase of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-switch", phase);
  await journal.markMigrationStarted("op-switch", 46, RUN);
  return journal;
}

function harness(journal: OperationJournal, targetVersion: number | null) {
  const state = new ShellState();
  state.settings = settingsOn(DB_A.realPath);
  const previews: Array<{
    path: string;
    settled: boolean;
    recover?: { backupDirectory?: string };
    revoked: boolean | undefined;
    trayWait: boolean;
  }> = [];
  const supervisor = {
    running: undefined,
    preview: async (path: string, options: { settled?: boolean; recover?: { backupDirectory?: string } } = {}) => {
      previews.push({
        path,
        settled: options.settled === true,
        ...(options.recover ? { recover: options.recover } : {}),
        revoked: (await journal.get("op-switch"))?.upgradeRun?.revoked,
        trayWait: state.waitingForDatabaseWriter,
      });
      if (targetVersion === null) {
        return {
          outcome: "checked" as const,
          preflight: { type: "preflight-result" as const, status: "missing" as const },
          willMigrate: false,
        };
      }
      return {
        outcome: "checked" as const,
        preflight: {
          type: "preflight-result" as const,
          status: "ok" as const,
          identity: DB_B,
          schemaVersion: targetVersion,
        },
        willMigrate: false,
      };
    },
  };
  const run = () =>
    recoverAtStartup({
      // The App imports the built package; the test's journal is the same class from the sources.
      journal: journal as never,
      state,
      supervisor: supervisor as never,
      detectLegacy: async () => ({ kind: "absent" }) as never,
      prepareRuntime: async () => undefined,
      platform: "linux",
      settingsLoad: "ok" as never,
      log: (() => undefined) as never,
    });
  return { state, previews, run };
}

describe("start-up recovery of an upgrade on another file than the settings' (S-2, M-1, B32 round 3)", () => {
  it.each([
    ["the copy still holds the old version", 46],
    ["the copy's upgrade committed", 57],
    ["the copy is gone", null],
  ] as const)(
    "copy to local disk interrupted (%s): reads the copy after revoking its run, and keeps the original",
    async (_label, version) => {
      const journal = await copyToLocalJournal();
      const { state, previews, run } = harness(journal, version);
      const result = await run();

      // The fence and the read concern the file the upgrade ran on, never the settings' database (A). That file is not
      // the one the App opens next, so the read leaves a hot journal beside it alone (#677 round 3).
      expect(previews).toEqual([{ path: DB_B.realPath, settled: true, revoked: true, trayWait: true }]);
      expect(state.waitingForDatabaseWriter).toBe(false);
      expect(result).toMatchObject({ holdStart: false });
      const switched = await journal.get("op-switch");
      expect(switched).toMatchObject({
        status: "interrupted",
        phase: "MANAGED",
        upgradeRun: { ...RUN, revoked: true },
      });
      // "Still using the previous database", not "update it in place": the user chose the copy to avoid exactly that.
      expect(switched?.recoveryNotice?.kind).toBe("db-kept");
    },
  );

  it("an upgrade of the settings' own database reads that file under the lock, after revoking its run", async () => {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    await journal.begin({
      operationId: "op-switch",
      kind: "restart",
      previousOwner: "MANAGED",
      selectedDb: DB_B,
      schemaVersionAtStart: null,
    });
    for (const phase of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-switch", phase);
    await journal.markMigrationStarted("op-switch", 46, RUN);
    const { state, previews, run } = harness(journal, 46);
    state.settings = settingsOn(DB_B.realPath);
    await run();
    // The settings' database is the one the App opens next: a hot journal beside it is applied, kept first (#677 round 3).
    expect(previews).toEqual([
      {
        path: DB_B.realPath,
        settled: true,
        recover: { backupDirectory: "/synthetic/backups" },
        revoked: true,
        trayWait: true,
      },
    ]);
    expect((await journal.get("op-switch"))?.recoveryNotice?.kind).toBe("upgrade-interrupted");
  });
});

describe("start-up recovery when another program keeps the database locked (graph red team M1)", () => {
  it("a plain read answered busy is not a file problem: it waits under the lock and reads, without repair", async () => {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    await journal.begin({
      operationId: "op-restart",
      kind: "restart",
      previousOwner: "MANAGED",
      selectedDb: DB_A,
      schemaVersionAtStart: null,
    });
    for (const phase of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-restart", phase);
    const state = new ShellState();
    state.settings = settingsOn(DB_A.realPath);
    const previews: Array<{ settled: boolean; trayWait: boolean }> = [];
    const supervisor = {
      running: undefined,
      preview: async (_path: string, options: { settled?: boolean } = {}) => {
        previews.push({ settled: options.settled === true, trayWait: state.waitingForDatabaseWriter });
        const preflight = options.settled
          ? { type: "preflight-result" as const, status: "ok" as const, identity: DB_A, schemaVersion: 57 }
          : { type: "preflight-result" as const, status: "busy" as const };
        return { outcome: "checked" as const, preflight, willMigrate: false };
      },
    };
    const result = await recoverAtStartup({
      journal: journal as never,
      state,
      supervisor: supervisor as never,
      detectLegacy: async () => ({ kind: "none" }) as never,
      prepareRuntime: async () => undefined,
      platform: "linux",
      settingsLoad: "ok" as never,
      log: (() => undefined) as never,
    });

    expect(previews).toEqual([
      { settled: false, trayWait: false },
      { settled: true, trayWait: true },
    ]);
    expect(state.waitingForDatabaseWriter).toBe(false);
    expect(result).toMatchObject({ holdStart: false });
    expect(await journal.get("op-restart")).not.toMatchObject({ phase: "NEEDS_REPAIR" });
  });
});
