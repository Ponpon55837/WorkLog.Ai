/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COPY_PATH_DETAIL,
  InMemoryOperationJournalStore,
  JournalStoreError,
  OPERATION_KINDS,
  OperationJournal,
  describeRecovery,
  isOwnCopyPath,
  runStartupRecovery,
  settleOrphanCopy,
  shellMessages,
  type CopySettlement,
  type OperationJournalFile,
  type OperationJournalStore,
  type OperationKind,
  type OperationRecord,
  type ProbeReport,
  type DesktopSettingsV1,
  type ServiceOwnerState,
} from "../../packages/desktop-core/src/index.js";
import { recoverAtStartup } from "../../apps/desktop/src/main/recovery-startup.js";
import { ShellState } from "../../apps/desktop/src/main/state.js";
import { DB_A, DB_B, makeClock, newInput, probe } from "./operations-helpers.js";

const PATH: Record<string, ServiceOwnerState[]> = {
  PREPARING: ["PREPARING"],
  QUIESCING: ["PREPARING", "QUIESCING"],
  STARTING: ["PREPARING", "QUIESCING", "STARTING"],
  MANAGED: ["PREPARING", "QUIESCING", "STARTING", "MANAGED"],
};

const noCopy = async (): Promise<CopySettlement> => "absent";

class CountingStore implements OperationJournalStore {
  loads = 0;
  saves = 0;
  private readonly inner = new InMemoryOperationJournalStore();
  async load(): Promise<OperationJournalFile | null> {
    this.loads += 1;
    return this.inner.load();
  }
  async save(file: OperationJournalFile): Promise<void> {
    this.saves += 1;
    await this.inner.save(file);
  }
}

async function journalWith(
  kind: OperationKind,
  phase: keyof typeof PATH,
  extra: Partial<Parameters<typeof newInput>[0]> = {},
  store: OperationJournalStore = new InMemoryOperationJournalStore(),
): Promise<OperationJournal> {
  const journal = new OperationJournal(store, makeClock());
  await journal.begin(newInput({ kind, ...extra }));
  for (const state of PATH[phase] ?? []) await journal.enterPhase("op-1", state);
  return journal;
}

function run(journal: OperationJournal, report: ProbeReport | (() => ProbeReport), settle = noCopy) {
  const probeFn = vi.fn(typeof report === "function" ? report : () => report);
  return {
    probeFn,
    result: runStartupRecovery({ journal, probe: probeFn, settleCopy: settle, log: () => undefined }),
  };
}

describe("start-up recovery when the journal cannot be read", () => {
  it.each(["newer-version", "unreadable"] as const)("holds the start and names the problem (%s)", async (code) => {
    const journal = new OperationJournal(
      {
        load: async () => {
          throw new JournalStoreError(code, "synthetic");
        },
        save: async () => undefined,
      },
      makeClock(),
    );
    expect(await runStartupRecovery({ journal, probe: probe(), settleCopy: noCopy, log: () => undefined })).toEqual({
      closed: 0,
      holdStart: true,
      journalProblem: code,
    });
  });
});

describe("start-up recovery when the settings file cannot be read", () => {
  it("closes nothing, deletes no copy, probes nothing and holds the start; the record stays open", async () => {
    const journal = await journalWith("change-db", "STARTING", {
      details: { [COPY_PATH_DETAIL]: "/synthetic/data/work-intelligence-local.sqlite" },
    });
    const settle = vi.fn(noCopy);
    const probeFn = vi.fn(probe());
    const result = await runStartupRecovery({
      journal,
      probe: probeFn,
      settleCopy: settle,
      settingsUnreadable: true,
      log: () => undefined,
    });
    expect(result).toEqual({ closed: 0, holdStart: true });
    expect(settle).not.toHaveBeenCalled();
    expect(probeFn).not.toHaveBeenCalled();
    expect(await journal.findInProgress()).not.toBeNull();
  });

  it("holds nothing when no operation is in progress", async () => {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    expect(
      await runStartupRecovery({
        journal,
        probe: probe(),
        settleCopy: noCopy,
        settingsUnreadable: true,
        log: () => undefined,
      }),
    ).toEqual({ closed: 0, holdStart: false });
  });
});

describe("start-up recovery with nothing to recover", () => {
  it("reads the journal once, never probes and never writes (the cost of an empty journal)", async () => {
    const store = new CountingStore();
    const journal = new OperationJournal(store, makeClock());
    const { probeFn, result } = run(journal, probe());
    expect(await result).toEqual({ closed: 0, holdStart: false });
    // The work is the contract: one read, no probe, no write (a probe or an fsync per start would show here).
    expect(probeFn).not.toHaveBeenCalled();
    expect(store.loads).toBe(1);
    expect(store.saves).toBe(0);
  });

  it("does not probe when every record is already closed", async () => {
    const store = new CountingStore();
    const journal = await journalWith("takeover", "MANAGED", {}, store);
    await journal.finish("op-1", "completed", {});
    const savesBefore = store.saves;
    const loadsBefore = store.loads;
    const { probeFn, result } = run(journal, probe());
    expect(await result).toEqual({ closed: 0, holdStart: false });
    expect(probeFn).not.toHaveBeenCalled();
    expect(store.saves).toBe(savesBefore);
    expect(store.loads).toBe(loadsBefore); // already cached in memory: no second read
  });

  it("changes nothing and claims nothing when the journal cannot be read", async () => {
    const failing: OperationJournalStore = {
      load: async () => {
        throw new Error("EIO");
      },
      save: async () => undefined,
    };
    const { probeFn, result } = run(new OperationJournal(failing, makeClock()), probe());
    // Fail closed: an unreadable journal may hold an interrupted operation, so the automatic start is held.
    expect(await result).toEqual({ closed: 0, holdStart: true, journalProblem: "unreadable" });
    expect(probeFn).not.toHaveBeenCalled();
  });
});

describe("start-up recovery decision table (every kind x phase)", () => {
  const PHASES = ["PREPARING", "QUIESCING", "STARTING", "MANAGED"] as const;
  const details: Partial<Record<OperationKind, Record<string, number>>> = { "change-port": { from: 3210, to: 43_210 } };

  for (const kind of OPERATION_KINDS) {
    for (const phase of PHASES) {
      it(`${kind} interrupted in ${phase} is closed from the real state and never restarts the old service`, async () => {
        const journal = await journalWith(kind, phase, { details: details[kind], previousOwner: "MANAGED" });
        const { probeFn, result } = run(
          journal,
          probe({ oldServiceRunning: false, oldServiceRegistered: false, settingsPort: 3210, settingsState: "active" }),
        );
        const outcome = await result;
        expect(probeFn).toHaveBeenCalledTimes(1);
        expect(outcome.closed).toBe(1);
        const record = (await journal.get("op-1")) as OperationRecord;
        expect(record.status).not.toBe("in-progress");
        expect(await journal.findInProgress()).toBeNull();
        if (record.status === "cancelled") expect(record.recoveryPolicy).toBe("restore-previous");
        expect(outcome.holdStart).toBe(record.status === "failed");
      });
    }
  }

  it("holds the start (repair-only) when the state cannot be told: a child still runs, or the probe throws", async () => {
    const running = await journalWith("takeover", "STARTING", { previousOwner: "MANAGED" });
    const first = await run(
      running,
      probe({ desktopChild: { running: true, identityVerified: true }, settingsState: "active" }),
    ).result;
    expect(first.holdStart).toBe(true);
    expect((await running.get("op-1"))?.status).toBe("failed");

    const thrown = await journalWith("change-db", "STARTING", { previousOwner: "MANAGED" });
    const second = await run(thrown, () => {
      throw new Error("probe failed");
    }).result;
    expect(second.holdStart).toBe(true);
    expect((await thrown.get("op-1"))?.status).toBe("failed");
  });

  it("closes an interrupted ordinary start silently when the settings are absent or hold its result", async () => {
    for (const settingsState of ["absent", "active"] as const) {
      const journal = await journalWith("takeover", "STARTING", { previousOwner: "UNCONFIGURED" });
      const outcome = await run(journal, probe({ settingsState, oldServiceRegistered: false })).result;
      expect(outcome.holdStart).toBe(false);
      expect(await journal.pendingNotices()).toEqual([]);
    }
  });

  it("port change: the settings name the old port -> kept; the new port -> applied; neither -> repair", async () => {
    const cases: [number | null, string, boolean][] = [
      [3210, "port-kept", false],
      [43_210, "port-applied", false],
      [4000, "needs-repair", true],
      [null, "needs-repair", true],
    ];
    for (const [settingsPort, kind, hold] of cases) {
      const journal = await journalWith("change-port", "STARTING", {
        previousOwner: "MANAGED",
        details: { from: 3210, to: 43_210 },
      });
      const outcome = await run(journal, probe({ settingsPort, settingsState: "active" })).result;
      const [notice] = await journal.pendingNotices();
      expect(notice?.recoveryNotice).toMatchObject({ kind, operation: "change-port", acknowledged: false });
      expect(outcome.holdStart).toBe(hold);
    }
  });

  it("database switch: the settings name the previous database -> kept; the target -> applied; unknown -> repair", async () => {
    const cases: [ProbeReport["dbIdentity"], string, boolean][] = [
      [DB_B, "db-kept", false],
      [DB_A, "db-applied", false],
      [null, "needs-repair", true],
    ];
    for (const [dbIdentity, kind, hold] of cases) {
      const journal = await journalWith("change-db", "STARTING", { previousOwner: "MANAGED", selectedDb: DB_A });
      const outcome = await run(journal, probe({ dbIdentity, settingsState: "active" })).result;
      const [notice] = await journal.pendingNotices();
      expect(notice?.recoveryNotice?.kind).toBe(kind);
      expect(outcome.holdStart).toBe(hold);
    }
  });

  it("restore with work to do becomes repair-only: the old service is never started by the App", async () => {
    const journal = await journalWith("restore", "QUIESCING", { previousOwner: "EXTERNAL" });
    const outcome = await run(journal, probe({ oldServiceRegistered: true, oldServiceEnabled: true })).result;
    const record = (await journal.get("op-1")) as OperationRecord;
    expect(outcome.holdStart).toBe(true);
    expect(record.status).toBe("failed");
    expect(record.recoveryNotice?.kind).toBe("needs-repair");
  });

  it("a migration that started is repair-only whatever the kind", async () => {
    const journal = await journalWith("change-db", "STARTING", { previousOwner: "MANAGED" });
    await journal.markMigrationStarted("op-1");
    const outcome = await run(journal, probe({ migrationEvidence: true })).result;
    expect(outcome.holdStart).toBe(true);
    expect((await journal.get("op-1"))?.migrationStarted).toBe(true);
  });

  it("legacy disable: still installed -> legacy-present (start held by the installed service, no repair)", async () => {
    const journal = await journalWith("legacy-disable", "STARTING", { previousOwner: "MANAGED" });
    const outcome = await run(journal, probe({ oldServiceRegistered: true, settingsState: "active" })).result;
    expect(outcome.holdStart).toBe(false);
    expect((await journal.pendingNotices())[0]?.recoveryNotice?.kind).toBe("legacy-present");
  });
});

describe("the copy to the local disk (L-10)", () => {
  const copyDetails = (copyPath: string) => ({ [COPY_PATH_DETAIL]: copyPath });

  it("closes the copy record by settling the copy, without probing the service", async () => {
    const journal = await journalWith("change-db", "PREPARING", { details: copyDetails("/synthetic/copy.sqlite") });
    const settle = vi.fn(async () => "removed" as CopySettlement);
    const { probeFn, result } = run(journal, probe(), settle);
    expect(await result).toEqual({ closed: 1, holdStart: false });
    expect(settle).toHaveBeenCalledWith("/synthetic/copy.sqlite", expect.objectContaining({ operationId: "op-1" }));
    expect(probeFn).not.toHaveBeenCalled();
    expect((await journal.get("op-1"))?.recoveryNotice?.kind).toBe("copy-removed");
  });

  it("closes silently when the settings use the copy or nothing was left", async () => {
    for (const settlement of ["in-use", "absent", "refused"] as const) {
      const journal = await journalWith("change-db", "PREPARING", { details: copyDetails("/synthetic/c.sqlite") });
      await run(journal, probe(), async () => settlement).result;
      expect(await journal.findInProgress()).toBeNull();
      expect(await journal.pendingNotices()).toEqual([]);
    }
  });

  it("treats a settle that throws as refused and still closes the record", async () => {
    const journal = await journalWith("change-db", "PREPARING", { details: copyDetails("/synthetic/c.sqlite") });
    await run(journal, probe(), async () => {
      throw new Error("EACCES");
    }).result;
    expect(await journal.findInProgress()).toBeNull();
  });
});

describe("settleOrphanCopy containment", () => {
  const dirs: string[] = [];
  // The child's `removeMadeDatabase` (tests/server) does this under the name lock; here only the main process's policy.
  const removeFiles = async (copyPath: string): Promise<"removed"> => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(`${copyPath}${suffix}`, { force: true });
    return "removed";
  };
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  async function copyFolder(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "wi-copy-"));
    dirs.push(dir);
    return dir;
  }
  const platform = process.platform;

  it("removes an unused copy with its WAL, shared-memory and journal files", async () => {
    const dir = await copyFolder();
    const copy = path.join(dir, "work-intelligence-local-2.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await writeFile(`${copy}${suffix}`, "x");
    await writeFile(path.join(dir, "work-intelligence-local.sqlite"), "keep");
    const outcome = await settleOrphanCopy({
      removeFiles,
      copyPath: copy,
      copyDirectory: dir,
      settingsDatabasePaths: [path.join(dir, "work-intelligence-local.sqlite")],
      platform,
    });
    expect(outcome).toBe("removed");
    expect(await readdir(dir)).toEqual(["work-intelligence-local.sqlite"]);
  });

  it("keeps a copy the settings name, and reports absent when it is already gone", async () => {
    const dir = await copyFolder();
    const copy = path.join(dir, "work-intelligence-local.sqlite");
    await writeFile(copy, "x");
    expect(
      await settleOrphanCopy({
        removeFiles,
        copyPath: copy,
        copyDirectory: dir,
        settingsDatabasePaths: [null, copy],
        platform,
      }),
    ).toBe("in-use");
    expect(await readdir(dir)).toEqual(["work-intelligence-local.sqlite"]);
    await rm(copy);
    expect(
      await settleOrphanCopy({ removeFiles, copyPath: copy, copyDirectory: dir, settingsDatabasePaths: [], platform }),
    ).toBe("absent");
  });

  it("refuses a copy file that was written long after its record: something uses it, it is not an orphan", async () => {
    const dir = await copyFolder();
    const copy = path.join(dir, "work-intelligence-local.sqlite");
    await writeFile(copy, "x");
    const recordWritten = new Date(Date.now() - 3_600_000).toISOString();
    expect(
      await settleOrphanCopy({
        removeFiles,
        copyPath: copy,
        copyDirectory: dir,
        settingsDatabasePaths: [],
        recordUpdatedAt: recordWritten,
        platform,
      }),
    ).toBe("refused");
    expect(await readdir(dir)).toEqual(["work-intelligence-local.sqlite"]);
    expect(
      await settleOrphanCopy({
        removeFiles,
        copyPath: copy,
        copyDirectory: dir,
        settingsDatabasePaths: [],
        recordUpdatedAt: new Date().toISOString(),
        platform,
      }),
    ).toBe("removed");
  });

  it("refuses anything outside the copy folder or not named like a copy, and touches nothing", async () => {
    const dir = await copyFolder();
    const other = await copyFolder();
    const outside = path.join(other, "work-intelligence-local.sqlite");
    const wrongName = path.join(dir, "notes.sqlite");
    const traversal = path.join(dir, "..", path.basename(other), "work-intelligence-local.sqlite");
    for (const file of [outside, wrongName]) await writeFile(file, "precious");
    for (const copyPath of [outside, wrongName, traversal, "relative.sqlite", ""]) {
      expect(
        await settleOrphanCopy({ removeFiles, copyPath, copyDirectory: dir, settingsDatabasePaths: [], platform }),
      ).toBe("refused");
    }
    expect(await readdir(other)).toEqual(["work-intelligence-local.sqlite"]);
    expect(await readdir(dir)).toEqual(["notes.sqlite"]);
    expect(isOwnCopyPath(path.join(dir, "work-intelligence-local-12.sqlite"), dir, platform)).toBe(true);
    expect(isOwnCopyPath(path.join(dir, "sub", "work-intelligence-local.sqlite"), dir, platform)).toBe(false);
  });

  it("refuses a folder or a symlink with a copy's name", async () => {
    const dir = await copyFolder();
    const folder = path.join(dir, "work-intelligence-local.sqlite");
    await mkdir(folder);
    expect(
      await settleOrphanCopy({
        removeFiles,
        copyPath: folder,
        copyDirectory: dir,
        settingsDatabasePaths: [],
        platform,
      }),
    ).toBe("refused");
    if (process.platform === "win32") return;
    const target = await copyFolder();
    const precious = path.join(target, "precious.txt");
    await writeFile(precious, "x");
    const link = path.join(dir, "work-intelligence-local-2.sqlite");
    await symlink(precious, link);
    expect(
      await settleOrphanCopy({ removeFiles, copyPath: link, copyDirectory: dir, settingsDatabasePaths: [], platform }),
    ).toBe("refused");
    expect(await readdir(target)).toEqual(["precious.txt"]);
  });
});

describe("describeRecovery", () => {
  const record = async (kind: OperationKind, extra = {}): Promise<OperationRecord> =>
    (await (await journalWith(kind, "STARTING", extra)).get("op-1")) as OperationRecord;
  const decision = (action: "none" | "repair") =>
    ({
      nextState: action === "none" ? "MANAGED" : "NEEDS_REPAIR",
      action,
      recoveryPolicy: "restore-previous",
      migrationStarted: false,
      restore: null,
      reason: "r",
    }) as const;

  it("says nothing for an ordinary start and something for every repair", async () => {
    expect(describeRecovery(await record("takeover"), decision("none"), probe()())).toBeNull();
    expect(describeRecovery(await record("restart"), decision("none"), probe()())).toBeNull();
    for (const kind of OPERATION_KINDS) {
      expect(describeRecovery(await record(kind), decision("repair"), probe()())?.kind).toBe("needs-repair");
    }
    expect(describeRecovery(await record("takeover"), decision("none"), null)?.kind).toBe("needs-repair");
  });

  it("names the Agent setup that was interrupted", async () => {
    expect(describeRecovery(await record("apply-agent"), decision("none"), probe()())?.kind).toBe("agent-interrupted");
  });
});

describe("recovery notices in the journal", () => {
  it("stores the notice in the write that closes the record, lists it newest first and acknowledges it once", async () => {
    const journal = await journalWith("change-port", "STARTING", {
      previousOwner: "MANAGED",
      details: { from: 3210, to: 43_210 },
    });
    await run(journal, probe({ settingsPort: 3210, settingsState: "active" })).result;
    const [pending] = await journal.pendingNotices();
    expect(pending).toMatchObject({ operationId: "op-1", status: "interrupted" });
    expect(pending?.recoveryNotice).toMatchObject({ kind: "port-kept", port: 3210, attemptedPort: 43_210 });
    expect(await journal.acknowledgeNotice("op-1")).toBe(true);
    expect(await journal.pendingNotices()).toEqual([]);
    expect(await journal.acknowledgeNotice("op-1")).toBe(false);
    expect(await journal.acknowledgeNotice("missing")).toBe(false);
  });
});

describe("start-up recovery after an upgrade the App was quit in (M2)", () => {
  async function quitDuringUpgrade(kind: OperationKind, previousOwner: ServiceOwnerState = "MANAGED") {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    await journal.begin(newInput({ kind, previousOwner, schemaVersionAtStart: null }));
    for (const state of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-1", state);
    await journal.markMigrationStarted("op-1", 46);
    return journal;
  }
  const stopped = { desktopChild: { running: false, identityVerified: false }, settingsState: "active" as const };

  it("records the version the file held before the upgrade, once", async () => {
    const journal = await quitDuringUpgrade("change-db");
    await journal.markMigrationStarted("op-1", 57);
    expect(await journal.get("op-1")).toMatchObject({
      migrationStarted: true,
      recoveryPolicy: "repair-only",
      schemaVersionAtStart: 46,
    });
  });

  it.each(["change-db", "restart"] as const)(
    "offers the upgrade again when the file still holds that version (%s): no repair, the start is not held",
    async (kind) => {
      const journal = await quitDuringUpgrade(kind);
      const { result } = run(journal, probe({ ...stopped, dbSchemaVersion: 46 })());
      expect(await result).toEqual({ closed: 1, holdStart: false });
      const closed = await journal.get("op-1");
      expect(closed).toMatchObject({ status: "interrupted", phase: "MANAGED" });
      expect(closed?.recoveryNotice).toMatchObject({ kind: "upgrade-interrupted", operation: kind });
    },
  );

  it.each(["change-db", "restart"] as const)(
    "accepts the new version when the upgrade committed before the start was cut off (%s): no repair, no second upgrade",
    async (kind) => {
      const journal = await quitDuringUpgrade(kind);
      const { result } = run(journal, probe({ ...stopped, dbSchemaVersion: 57 })());
      expect(await result).toEqual({ closed: 1, holdStart: false });
      const closed = await journal.get("op-1");
      // Still marked migrated and repair-only: nothing may hand this file back to the old service.
      expect(closed).toMatchObject({ status: "interrupted", phase: "MANAGED", migrationStarted: true });
      expect(closed?.recoveryPolicy).toBe("repair-only");
      expect(closed?.recoveryNotice).toMatchObject({ kind: "upgrade-finished", operation: kind });
    },
  );

  it("never hands a committed upgrade back to the old service, which would have to be restarted", async () => {
    const journal = await quitDuringUpgrade("takeover", "EXTERNAL");
    const { result } = run(journal, probe({ ...stopped, dbSchemaVersion: 57, oldServiceRegistered: true })());
    expect(await result).toEqual({ closed: 1, holdStart: false });
    expect(await journal.get("op-1")).toMatchObject({ phase: "MANAGED", recoveryPolicy: "repair-only" });
  });

  it("still needs repair when the version is unknown or went back, when a child or the old service runs, or with evidence", async () => {
    for (const report of [
      probe({ ...stopped, dbSchemaVersion: null })(),
      probe({ ...stopped, dbSchemaVersion: 45 })(),
      probe({ ...stopped, dbSchemaVersion: 46, migrationEvidence: true })(),
      probe({ ...stopped, dbSchemaVersion: 57, migrationEvidence: true })(),
      probe({ ...stopped, dbSchemaVersion: 57, oldServiceRunning: true })(),
    ]) {
      const journal = await quitDuringUpgrade("change-db");
      expect(await run(journal, report).result).toEqual({ closed: 1, holdStart: true });
      expect((await journal.get("op-1"))?.recoveryNotice?.kind).toBe("needs-repair");
    }
  });

  it("needs repair for a journal written before the version was recorded", async () => {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    await journal.begin(newInput({ kind: "change-db", previousOwner: "MANAGED", schemaVersionAtStart: null }));
    for (const state of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-1", state);
    await journal.markMigrationStarted("op-1");
    expect(await run(journal, probe({ ...stopped, dbSchemaVersion: 46 })()).result).toEqual({
      closed: 1,
      holdStart: true,
    });
  });
});

describe("the M2 ending is classified the same for every operation (B32 S-2, S-5)", () => {
  // Only the starts that carry allowSchemaMigration can leave a record awaiting an upgrade's ending: the first-run
  // takeover and the database switch (apps/desktop/src/main/backend.ts). Restore, maintenance and restart call
  // `startOnce(kind, undefined, ...)` or `start("restart")` without it, so the supervisor refuses the upgrade before
  // `markMigrationStarted` (B32 round 3, N-8; round 4, S-b). Each case runs the App's own start-up recovery
  // (`recoverAtStartup`) on a journal whose upgrade recorded its run, so the probe revokes the run and reads the file the
  // run names, whatever the settings say (S-a).
  const UPGRADING_KINDS = ["takeover", "change-db"] as const;
  const OWNERS = ["UNCONFIGURED", "MANAGED", "EXTERNAL"] as const;
  const SETTINGS = ["absent", "active", "no-active"] as const;
  const ENDINGS = [
    ["rolled-back", 46],
    ["committed", 57],
  ] as const;
  // Where the switch's settings point: at the file the upgrade ran on (the switch committed its settings), or still at
  // the previous database (it never switched). A takeover upgrades the settings' own database, or the first run's
  // staged one while no settings file exists yet.
  const TARGETS = ["in settings", "not in settings"] as const;
  const RUN = { id: "synthetic-upgrade-run-0123456789-matrix", databasePath: DB_A.realPath };
  const cases = UPGRADING_KINDS.flatMap((kind) =>
    OWNERS.flatMap((previousOwner) =>
      SETTINGS.flatMap((settingsState) =>
        TARGETS.filter(
          (target) => target === "in settings" || (kind === "change-db" && settingsState !== "absent"),
        ).flatMap((target) =>
          ENDINGS.map(([ending, version]) => ({ kind, previousOwner, settingsState, target, ending, version })),
        ),
      ),
    ),
  );

  async function upgradeQuitBy(kind: (typeof UPGRADING_KINDS)[number], previousOwner: (typeof OWNERS)[number]) {
    const journal = new OperationJournal(new InMemoryOperationJournalStore(), makeClock());
    await journal.begin(newInput({ kind, previousOwner, schemaVersionAtStart: null }));
    for (const state of ["PREPARING", "STARTING"] as const) await journal.enterPhase("op-1", state);
    await journal.markMigrationStarted("op-1", 46, RUN);
    return journal;
  }

  function settingsFor(state: (typeof SETTINGS)[number], target: (typeof TARGETS)[number]): DesktopSettingsV1 | null {
    if (state === "absent") return null;
    const databasePath = target === "in settings" ? DB_A.realPath : DB_B.realPath;
    return {
      configVersion: 1,
      installId: "synthetic-install",
      desired: { databasePath, port: 43_100, launchAtLogin: false, backupDirectory: "/synthetic/backups" },
      active:
        state === "active"
          ? { databaseIdentity: DB_B, port: 43_100, runtimeVersion: "9.9.9", serviceOwner: "desktop" }
          : null,
    } as unknown as DesktopSettingsV1;
  }

  async function recoverInApp(
    journal: OperationJournal,
    options: {
      settings: DesktopSettingsV1 | null;
      version: number;
      oldService: "running" | "stopped" | "none";
    },
  ) {
    const state = new ShellState();
    state.settings = options.settings;
    const previews: Array<{ path: string; revoked: boolean | undefined }> = [];
    const supervisor = {
      running: undefined,
      preview: async (path: string) => {
        previews.push({ path, revoked: (await journal.get("op-1"))?.upgradeRun?.revoked });
        return {
          outcome: "checked" as const,
          preflight: {
            type: "preflight-result" as const,
            status: "ok" as const,
            identity: DB_A,
            schemaVersion: options.version,
          },
          willMigrate: false,
        };
      },
    };
    const detection =
      options.oldService === "none"
        ? { kind: "none" }
        : { kind: "found", running: options.oldService, enabled: "enabled", recognised: true };
    const result = await recoverAtStartup({
      // The App imports the built package; the test's journal is the same class from the sources.
      journal: journal as never,
      state,
      supervisor: supervisor as never,
      storage: { last: () => ({ risk: "none" }), classify: async () => ({ risk: "none" }) } as never,
      detectLegacy: async () => detection as never,
      prepareRuntime: async () => undefined,
      platform: "linux",
      settingsLoad: "ok" as never,
      log: (() => undefined) as never,
    });
    return { result, previews };
  }

  // An upgrade that never committed is as if its start never ran: the App owns the service and offers the update again
  // from the Status tab, whoever owned the service before. A committed one goes on to the start it was in.
  const NOTICE = { "rolled-back": "upgrade-interrupted", committed: "upgrade-finished" } as const;

  it.each(cases)(
    "$kind from $previousOwner with settings $settingsState, target $target, $ending, no other service running",
    async ({ kind, previousOwner, settingsState, target, ending, version }) => {
      const journal = await upgradeQuitBy(kind, previousOwner);
      const { result, previews } = await recoverInApp(journal, {
        settings: settingsFor(settingsState, target),
        version,
        oldService: previousOwner === "EXTERNAL" ? "stopped" : "none",
      });

      // The run is revoked before the file it names is read, with or without settings (S-a): a plain read, then the read
      // under the write lock.
      expect(previews).toEqual([
        { path: RUN.databasePath, revoked: true },
        { path: RUN.databasePath, revoked: true },
      ]);
      expect(result).toEqual({ closed: 1, holdStart: false });
      const closed = await journal.get("op-1");
      expect(closed?.upgradeRun).toEqual({ ...RUN, revoked: true });
      if (target === "not in settings") {
        // The switch never committed its settings: the App keeps the previous database, whatever the target holds.
        expect(closed).toMatchObject({ status: "interrupted", phase: "MANAGED" });
        expect(closed?.recoveryNotice).toMatchObject({ kind: "db-kept", operation: kind });
        return;
      }
      expect(closed).toMatchObject({ status: "interrupted", phase: "MANAGED", recoveryPolicy: "repair-only" });
      expect(closed?.recoveryNotice).toMatchObject({ kind: NOTICE[ending], operation: kind });
    },
  );

  // S-5: while a service the App did not start still runs, the App does not own the service, so it neither says so nor
  // points to its update button. The file is closed as needing a look, the start is held, and the notice names why.
  it.each(cases)(
    "$kind from $previousOwner with settings $settingsState, target $target, $ending, the other service still running",
    async ({ kind, previousOwner, settingsState, target, ending, version }) => {
      const journal = await upgradeQuitBy(kind, previousOwner);
      const { result, previews } = await recoverInApp(journal, {
        settings: settingsFor(settingsState, target),
        version,
        oldService: "running",
      });

      expect(previews).toEqual([
        { path: RUN.databasePath, revoked: true },
        { path: RUN.databasePath, revoked: true },
      ]);
      expect(result).toEqual({ closed: 1, holdStart: true });
      const closed = await journal.get("op-1");
      expect(closed).toMatchObject({ status: "failed", phase: "NEEDS_REPAIR" });
      expect(closed?.recoveryNotice).toMatchObject({
        kind: ending === "rolled-back" ? "upgrade-other-service" : "needs-repair",
        operation: kind,
      });
    },
  );

  it("points to the update button, which the App shows because it now owns the service", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = shellMessages(locale);
      expect(messages.recoveryNextSteps["upgrade-interrupted"]).toContain(messages.actionApproveMigration);
    }
  });
});
