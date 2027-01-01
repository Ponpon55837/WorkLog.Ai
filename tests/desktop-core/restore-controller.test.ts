import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { describe, expect, it } from "vitest";
import { createRestore, type RestoreOptions } from "../../apps/desktop/src/main/restore.js";
import { comparisonText, restoreMessages } from "../../packages/desktop-core/src/shell/restore-i18n.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import type { StorageRisk } from "../../packages/shared/src/storage-risk.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { eventually } from "../helpers/eventually.js";

const DATABASE = "/synthetic/data/work-intelligence.sqlite";
const WINDOW = 3;

type ItemStatus = "ok" | "newer-schema" | "corrupt" | "not-database";
type RestoreStatus = "ok" | "in-use" | "locked" | "corrupt" | "upgrade-not-allowed" | "failed" | "preview-changed";

const EXPECTED = { source: "a".repeat(64), current: "synthetic-database-id:12" };
const COUNTS = { onlyCurrent: 1, onlyBackup: 2, stateChanged: 3 };

interface Setup {
  readonly noDatabase?: boolean;
  readonly items?: ReadonlyArray<{ fileName: string; status: ItemStatus }>;
  readonly chosen?: string | null;
  readonly operation?: boolean;
  readonly busyActivity?: boolean;
  readonly agents?: boolean;
  readonly confirm?: boolean;
  readonly restore?: RestoreStatus;
  /** The child answers that storage stopped, with this code. */
  readonly stopCode?: string;
  /** The child's `previousKeptAs`, on any status. */
  readonly keptAs?: string;
  readonly startFails?: boolean;
  readonly noVerdict?: boolean;
  readonly fingerprints?: readonly [string | null, string | null];
  /** A real file, fingerprinted as the product does. */
  readonly database?: string;
  readonly onReplace?: () => void;
  readonly lockDuringLateCheck?: boolean;
  readonly restart?: { ok: true } | { ok: false; code: string };
  readonly roots?: readonly string[];
  readonly relocateChoices?: readonly ("choose" | "skip" | "cancel")[];
  readonly folders?: readonly (string | null)[];
  readonly existing?: readonly string[];
  /** The verdict on the location, asked at each decision. */
  readonly risk?: () => StorageRisk;
  readonly onConfirm?: () => void;
  /** The App's database path, read at each use. */
  readonly databasePath?: () => string;
  /** The listed backups are older than this version, so restoring one updates it. */
  readonly older?: boolean;
  readonly toLocalFails?: boolean;
  /** What the preview child does when asked to compare. */
  readonly compare?: (signal: AbortSignal) => Promise<unknown>;
}

function setup(options: Setup = {}) {
  const events: string[] = [];
  const confirmations: unknown[] = [];
  const restoreRequests: unknown[] = [];
  const inspectRequests: Array<Record<string, unknown>> = [];
  let running: { port: number } | undefined = { port: 43_100 };
  let cleared = 0;
  const failures: string[] = [];
  let fingerprintCalls = 0;
  let activityCalls = 0;
  const relocations: unknown[] = [];
  const judged: string[] = [];
  const toLocal: unknown[] = [];
  const compares: Array<{ source: string; databasePath: string; after: string[] }> = [];
  const comparing: boolean[] = [];
  let folderCalls = 0;
  const state = {
    busy: false,
    locale: "en" as const,
    databasePath: () => (options.noDatabase ? null : (options.databasePath?.() ?? options.database ?? DATABASE)),
    backupDirectory: () => null,
    touch: () => events.push("touch"),
  };
  const items = options.items ?? [{ fileName: "good.sqlite", status: "ok" as const }];
  const controllerOptions = {
    state,
    coordinator: { current: () => (options.operation ? { kind: "legacy-disable" } : null) },
    supervisor: {
      get running() {
        return running;
      },
      queryActivity: async () => {
        activityCalls += 1;
        if (options.lockDuringLateCheck && activityCalls === 2) state.busy = true;
        return options.busyActivity
          ? { status: "known" as const, busy: ["import" as const], pendingImport: false }
          : { status: "known" as const, busy: [], pendingImport: false };
      },
      inspectBackups: async (request: Record<string, unknown>) => {
        inspectRequests.push(request);
        const files = request.files as string[] | undefined;
        const list = files
          ? files.map((file) => ({
              fileName: file.split("/").pop() as string,
              status: options.items?.[0]?.status ?? ("ok" as const),
            }))
          : items;
        return {
          outcome: "checked" as const,
          result: {
            type: "inspect-result",
            directoryReadable: true,
            items: list.map((item) => ({
              path: `/synthetic/backups/${item.fileName}`,
              fileName: item.fileName,
              kind: "manual",
              createdAt: "2026-01-02T03:04:05.000Z",
              bytes: 4096,
              needsMigration: options.older === true,
              status: item.status,
              ...(item.status === "ok" ? { schemaVersion: 9, projects: 2, sessions: 5 } : {}),
            })),
          },
        };
      },
      backupRoots: async () => ({
        outcome: "checked" as const,
        result: {
          type: "backup-roots-result",
          status: "ok",
          roots: (options.roots ?? []).map((path) => ({ path, name: "" })),
        },
      }),
      compareBackup: async (source: string, databasePath: string, signal: AbortSignal) => {
        compares.push({ source, databasePath, after: [...events] });
        if (options.compare) return options.compare(signal);
        return { outcome: "checked" as const, result: { status: "compared", ...COUNTS, expected: EXPECTED } };
      },
      restoreDatabase: async (request: unknown) => {
        events.push("replace");
        restoreRequests.push(request);
        options.onReplace?.();
        if (options.noVerdict) return { outcome: "unknown" as const, code: "CHILD_EXITED", detail: "the child ended" };
        const status = options.stopCode ? "stopped" : (options.restore ?? "ok");
        return {
          outcome: "checked" as const,
          result: {
            type: "restore-result",
            status,
            ...(options.stopCode ? { code: options.stopCode } : {}),
            ...(status === "ok"
              ? {
                  safetyBackup: "safety.sqlite",
                  projects: 2,
                  sessions: 5,
                  schemaVersion: 9,
                  ...(options.roots ? { remappedProjects: restoreRemapCount(request) } : {}),
                }
              : {}),
            ...(options.keptAs ? { previousKeptAs: options.keptAs } : {}),
          },
        };
      },
    },
    storage: {
      classify: async (path: string) => {
        judged.push(path);
        return { risk: options.risk?.() ?? "none", evidence: [], symlinked: false };
      },
    },
    backend: {
      restoreWhileStopped: async (replace: (context: unknown) => Promise<unknown>) => {
        events.push("stop");
        running = undefined;
        try {
          await replace({ markMigrationStarted: async () => events.push("point-of-no-return") });
        } catch {
          return { ok: false as const, code: "RESTORE_FAILED" };
        }
        if (options.startFails) return { ok: false as const, code: "DB_INTEGRITY_CHECK_FAILED" };
        events.push("start");
        running = { port: 43_100 };
        return { ok: true as const };
      },
      start: async (kind: string) => {
        events.push(`start-${kind}`);
        const outcome = options.restart ?? { ok: true as const };
        if (outcome.ok) running = { port: 43_100 };
        return outcome;
      },
      presenter: () => ({
        clear: () => (cleared += 1),
        present: ({ code }: { code: string }) => failures.push(`present:${code}`),
      }),
      recovery: {
        cancel: () => events.push("cancel-recovery"),
        handleFailure: ({ code }: { code: string }) => failures.push(code),
      },
    },
    ...(options.database
      ? {}
      : {
          fingerprint: () => {
            const [before, after] = options.fingerprints ?? [null, null];
            fingerprintCalls += 1;
            return fingerprintCalls === 1 ? before : after;
          },
        }),
    agentsRunning: async () => options.agents === true,
    ...(options.roots
      ? {
          relocate: async (details: unknown) => {
            relocations.push(details);
            return options.relocateChoices?.[relocations.length - 1] ?? "skip";
          },
          chooseFolder: async () => options.folders?.[folderCalls++] ?? null,
          directoryExists: async (folder: string) => (options.existing ?? []).includes(folder),
        }
      : {}),
    chooseFile: async () => (options.chosen === undefined ? "/synthetic/backups/chosen.sqlite" : options.chosen),
    confirm: async (details: unknown) => {
      events.push("confirm");
      confirmations.push(details);
      options.onConfirm?.();
      return options.confirm ?? true;
    },
    backupsChanged: () => events.push("backups-changed"),
    toLocal: async (backup: unknown) => {
      toLocal.push({ backup, action: (state as { busyAction?: string }).busyAction });
      return { ok: options.toLocalFails !== true, message: "said by the way out" };
    },
    log: () => undefined,
    comparing: (active: boolean) => comparing.push(active),
  };
  const controller = createRestore(controllerOptions as unknown as RestoreOptions);
  return {
    controller,
    events,
    state,
    confirmations,
    relocations,
    judged,
    toLocal,
    restoreRequests,
    inspectRequests,
    compares,
    comparing,
    failures,
    cleared: () => cleared,
    isRunning: () => running !== undefined,
  };
}

function restoreRemapCount(request: unknown): number {
  return ((request as { remap?: unknown[] }).remap ?? []).length;
}

async function firstListedId(controller: ReturnType<typeof setup>["controller"]): Promise<string> {
  const listed = await controller.list(WINDOW);
  if (!listed.ok) throw new Error("list failed");
  const id = listed.backups.find((backup) => backup.backupId !== undefined)?.backupId;
  if (id === undefined) throw new Error("no restorable backup listed");
  return id;
}

describe("listing and choosing backups", () => {
  it("issues ids only for restorable backups, and never shows a path", async () => {
    const { controller } = setup({
      items: [
        { fileName: "good.sqlite", status: "ok" },
        { fileName: "newer.sqlite", status: "newer-schema" },
        { fileName: "broken.sqlite", status: "corrupt" },
      ],
    });
    const listed = await controller.list(WINDOW);
    if (!listed.ok) throw new Error("expected ok");
    expect(listed.backups.map((backup) => [backup.fileName, backup.problem, backup.backupId !== undefined])).toEqual([
      ["good.sqlite", null, true],
      ["newer.sqlite", "newer-schema", false],
      ["broken.sqlite", "corrupt", false],
    ]);
    expect(JSON.stringify(listed)).not.toContain("/synthetic");
  });

  it("is reachable with no database: nothing listed, nothing asked of the child", async () => {
    const { controller, inspectRequests } = setup({ noDatabase: true });
    expect(await controller.list(WINDOW)).toMatchObject({ ok: true, noDatabase: true, backups: [] });
    expect(inspectRequests).toEqual([]);
  });

  it("reports running Agents with the list", async () => {
    const listed = await setup({ agents: true }).controller.list(WINDOW);
    expect(listed).toMatchObject({ ok: true, agentsRunning: true });
  });

  it("refuses a chosen file that is not restorable, before any confirmation", async () => {
    for (const status of ["newer-schema", "corrupt", "not-database"] as const) {
      const { controller, confirmations } = setup({ items: [{ fileName: "x", status }] });
      expect(await controller.pick(WINDOW)).toMatchObject({ ok: false, reason: status });
      expect(confirmations).toEqual([]);
    }
  });

  it("returns a cancelled chooser as cancelled, and a good file as an id without its path", async () => {
    expect(await setup({ chosen: null }).controller.pick(WINDOW)).toEqual({ ok: false, reason: "cancelled" });
    const picked = await setup().controller.pick(WINDOW);
    if (!picked.ok) throw new Error("expected ok");
    expect(picked.backup.backupId).toBeDefined();
    expect(JSON.stringify(picked)).not.toContain("/synthetic");
  });
});

describe("running a restore", () => {
  it("confirms first, then stops, replaces, starts, and reports the counts and the safety backup", async () => {
    const { controller, events, confirmations, restoreRequests } = setup();
    const id = await firstListedId(controller);
    const result = await controller.run(WINDOW, id);
    expect(result).toEqual({ ok: true, safetyBackup: "safety.sqlite", projects: 2, sessions: 5 });
    expect(events.indexOf("confirm")).toBeLessThan(events.indexOf("stop"));
    expect(events.filter((event) => ["stop", "replace", "start"].includes(event))).toEqual([
      "stop",
      "replace",
      "start",
    ]);
    expect(confirmations).toEqual([expect.objectContaining({ database: null, size: expect.any(String) })]);
    expect(restoreRequests).toEqual([
      expect.objectContaining({ source: "/synthetic/backups/good.sqlite", databasePath: DATABASE }),
    ]);
  });

  it("uses a token only once", async () => {
    const { controller } = setup();
    const id = await firstListedId(controller);
    await controller.run(WINDOW, id);
    expect(await controller.run(WINDOW, id)).toMatchObject({ ok: false, reason: "expired" });
  });

  it("refuses an id of another window", async () => {
    const { controller, events } = setup();
    const id = await firstListedId(controller);
    expect(await controller.run(WINDOW + 1, id)).toMatchObject({ ok: false, reason: "expired" });
    expect(events).toEqual([]);
  });

  it("says the real reason it is busy and stops nothing", async () => {
    const operation = setup({ operation: true });
    expect(await operation.controller.run(WINDOW, await firstListedId(operation.controller))).toMatchObject({
      ok: false,
      reason: "busy",
      busy: { source: "operation", operation: "legacy-disable" },
    });
    const activity = setup({ busyActivity: true });
    expect(await activity.controller.run(WINDOW, await firstListedId(activity.controller))).toMatchObject({
      ok: false,
      reason: "busy",
      busy: { source: "activity", activities: ["import"] },
    });
    expect(operation.events).toEqual([]);
    expect(activity.events).toEqual([]);
  });

  it("refuses while an Agent runs: no dialog, nothing stopped, and the id can be used again", async () => {
    const { controller, events, confirmations } = setup({ agents: true });
    const id = await firstListedId(controller);
    expect(await controller.run(WINDOW, id)).toMatchObject({ ok: false, reason: "agents-running", dataIntact: true });
    expect(confirmations).toEqual([]);
    expect(events).toEqual([]);
    expect(await controller.run(WINDOW, id)).toMatchObject({ reason: "agents-running" });
  });

  it("stops nothing when the user cancels the confirmation", async () => {
    const { controller, events } = setup({ confirm: false });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
      ok: false,
      reason: "cancelled",
    });
    expect(events).toEqual(["confirm"]);
  });

  it.each(["locked", "in-use", "failed"] as const)(
    "a refused replacement (%s) leaves the data alone and brings the original backend back",
    async (restore) => {
      const { controller, events, isRunning, state } = setup({ restore });
      const id = await firstListedId(controller);
      const result = await controller.run(WINDOW, id);
      expect(result).toMatchObject({ ok: false, dataIntact: true, backendRunning: true });
      expect(events).toContain("start-restart");
      expect(isRunning()).toBe(true);
      expect(state.busy).toBe(false);
      expect(await controller.run(WINDOW, id)).toMatchObject({ ok: false });
    },
  );

  it("asks for the location when the backend has stopped, right before it hands the name on (#666)", async () => {
    let risk: StorageRisk = "none";
    const { controller, restoreRequests, judged } = setup({
      risk: () => risk,
      // The location becomes a synced folder while the confirmation is open.
      onConfirm: () => (risk = "cloud-sync"),
    });
    await controller.run(WINDOW, await firstListedId(controller));
    expect(judged.at(-1)).toBe(databaseName(DATABASE));
    expect(restoreRequests).toMatchObject([{ databasePath: DATABASE, upgradeAllowedAt: null }]);
    const allowed = setup();
    await allowed.controller.run(WINDOW, await firstListedId(allowed.controller));
    expect(allowed.restoreRequests).toMatchObject([{ upgradeAllowedAt: databaseName(DATABASE) }]);
  });

  it("refuses an older backup before it asks or stops anything, and the same backup may be used again (#666)", async () => {
    let risk: StorageRisk = "hard-link";
    const { controller, events, confirmations, isRunning } = setup({ older: true, agents: true, risk: () => risk });
    const id = await firstListedId(controller);
    const refusal = { ok: false, reason: "migration-blocked-by-storage", dataIntact: true, backendRunning: true };
    for (let press = 1; press <= 2; press += 1) expect(await controller.run(WINDOW, id)).toEqual(refusal);
    expect(events).toEqual([]);
    expect(confirmations).toEqual([]);
    expect(isRunning()).toBe(true);
    // Judged at each press: the second name is gone, and the restore goes on to its next check.
    risk = "none";
    expect(await controller.run(WINDOW, id)).toMatchObject({ reason: "agents-running" });
  });

  it("restores a backup of this version at that location as before", async () => {
    const { controller, restoreRequests } = setup({ risk: () => "hard-link" });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({ ok: true });
    expect(restoreRequests).toHaveLength(1);
  });

  it("the way out takes the backup that was refused, holds the page's lock, and is used up only by a success", async () => {
    const refused = setup({ older: true, risk: () => "cloud-sync", toLocalFails: true });
    const id = await firstListedId(refused.controller);
    await refused.controller.run(WINDOW, id);
    const failed = { ok: false, message: "said by the way out" };
    for (let press = 1; press <= 2; press += 1) expect(await refused.controller.runToLocal(WINDOW, id)).toEqual(failed);
    expect(refused.toLocal[0]).toMatchObject({
      backup: { path: "/synthetic/backups/good.sqlite" },
      action: "copy-to-local",
    });
    const done = setup({ older: true });
    const used = await firstListedId(done.controller);
    expect(await done.controller.runToLocal(WINDOW, used)).toMatchObject({ ok: true });
    expect(await done.controller.runToLocal(WINDOW, used)).toMatchObject({ ok: false });
    expect(done.toLocal).toHaveLength(1);
  });

  it("the way out waits for what the Dashboard writes", async () => {
    const { controller, toLocal } = setup({ older: true, busyActivity: true });
    expect(await controller.runToLocal(WINDOW, await firstListedId(controller))).toMatchObject({ ok: false });
    expect(toLocal).toEqual([]);
  });

  it("a restore the location held back says so, and the same backup may be used again", async () => {
    const { controller, isRunning } = setup({ restore: "upgrade-not-allowed" });
    const id = await firstListedId(controller);
    const refusal = { ok: false, reason: "migration-blocked-by-storage", dataIntact: true, backendRunning: true };
    expect(await controller.run(WINDOW, id)).toMatchObject(refusal);
    expect(isRunning()).toBe(true);
    expect(await controller.run(WINDOW, id)).toMatchObject(refusal);
  });

  it("a corrupt backup stays refused, and the original backend still comes back", async () => {
    const { controller, isRunning } = setup({ restore: "corrupt" });
    const id = await firstListedId(controller);
    expect(await controller.run(WINDOW, id)).toMatchObject({ ok: false, reason: "corrupt", dataIntact: true });
    expect(isRunning()).toBe(true);
    expect(await controller.run(WINDOW, id)).toMatchObject({ reason: "expired" });
  });

  // The replacement was refused and the set moved aside could not go back: never "nothing changed", and the name is kept.
  it("passes on where the files are when a refused restore could not put them back", async () => {
    const keptAs = "work.sqlite.replaced-20260101T000000Z-0a1b2c3d";
    const { controller } = setup({ restore: "locked", keptAs });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
      ok: false,
      reason: "locked",
      dataIntact: false,
      previousKeptAs: keptAs,
    });
  });

  it("reports the backend as not running when it cannot be brought back, with the data still intact", async () => {
    const { controller, failures } = setup({ restore: "locked", restart: { ok: false, code: "REPAIR_REQUIRED" } });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
      ok: false,
      reason: "locked",
      dataIntact: true,
      backendRunning: false,
    });
    expect(failures).toContain("REPAIR_REQUIRED");
  });

  it.each([
    ["DATABASE_BUSY", true],
    ["DATABASE_READ_ONLY", true],
    ["DATABASE_UPGRADE_REVOKED", true],
    ["DATABASE_UPGRADE_UNCONFIRMED", true],
    ["DATABASE_SCHEMA_VERSION_INVALID", false],
    ["DATABASE_MIGRATION_FAILED", false],
    ["DATABASE_NEEDS_RECOVERY", false],
    ["DATABASE_TEXT_ENCODING_UNSUPPORTED", false],
  ])("after the stop %s keeps the same backup choosable: %s", async (stopCode, again) => {
    const { controller } = setup({ stopCode });
    const id = await firstListedId(controller);
    expect(await controller.run(WINDOW, id)).toMatchObject({ reason: stopCode });
    expect(await controller.run(WINDOW, id)).toMatchObject({ reason: again ? stopCode : "expired" });
  });

  it("claims nothing when the restore child gave no verdict and the database cannot be shown unchanged", async () => {
    for (const fingerprints of [undefined, ["a", "b"], ["a", null]] as const) {
      const { controller, isRunning, state } = setup({ noVerdict: true, ...(fingerprints ? { fingerprints } : {}) });
      const id = await firstListedId(controller);
      const result = await controller.run(WINDOW, id);
      expect(result).toMatchObject({ ok: false, reason: "outcome-unknown", dataIntact: false });
      expect(isRunning()).toBe(true);
      expect(state.busy).toBe(false);
      expect(await controller.run(WINDOW, id)).toMatchObject({ reason: "expired" });
    }
  });

  it("claims nothing after a silent child that only wrote beside the main file", async () => {
    const directory = makeTemporaryDirectory("wi-restore-wal-");
    const database = path.join(directory, "work.sqlite");
    const initial = new DatabaseSync(database);
    initial.exec("PRAGMA journal_mode = WAL; CREATE TABLE rows (value TEXT);");
    initial.close();
    const writers: DatabaseSync[] = [];
    try {
      const { controller } = setup({
        noVerdict: true,
        database,
        onReplace: () => {
          const writer = new DatabaseSync(database);
          writers.push(writer);
          writer.exec("INSERT INTO rows VALUES ('half-done')");
        },
      });
      expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
        reason: "outcome-unknown",
        dataIntact: false,
      });
    } finally {
      for (const writer of writers) writer.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("calls the original kept after a silent child only when the file is provably the same", async () => {
    const { controller } = setup({ noVerdict: true, fingerprints: ["same", "same"] });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
      ok: false,
      reason: "failed",
      dataIntact: true,
    });
  });

  it("does not take, or clear, the lock of a page action that started during the last busy check", async () => {
    const { controller, state, events } = setup({ lockDuringLateCheck: true });
    const result = await controller.run(WINDOW, await firstListedId(controller));
    expect(result).toMatchObject({ ok: false, reason: "busy", busy: { source: "page-action" } });
    expect(state.busy).toBe(true);
    expect(events).not.toContain("stop");
  });

  it("when the restored database does not start, says so and points to the safety backup", async () => {
    const { controller } = setup({ startFails: true });
    expect(await controller.run(WINDOW, await firstListedId(controller))).toMatchObject({
      ok: false,
      reason: "start-failed",
      dataIntact: false,
      safetyBackup: "safety.sqlite",
      errorCode: "DB_INTEGRITY_CHECK_FAILED",
    });
  });
});

describe("restoring on a new computer: project folders that are not here", () => {
  const OLD = ["/old/home/work/alpha", "/old/home/work/beta"];

  it("asks, lets the user choose the new place, and restores with the matching folders moved", async () => {
    const { controller, relocations, restoreRequests, confirmations } = setup({
      roots: OLD,
      relocateChoices: ["choose"],
      folders: ["/new/work"],
      existing: [path.join("/new/work", "alpha"), path.join("/new/work", "beta")],
    });
    const result = await controller.run(WINDOW, await firstListedId(controller));
    expect(relocations).toEqual([{ total: 2, missing: 2, mapped: 0, noMatch: false }]);
    expect(restoreRequests).toMatchObject([
      {
        remap: [
          { from: "/old/home/work/alpha", to: path.join("/new/work", "alpha") },
          { from: "/old/home/work/beta", to: path.join("/new/work", "beta") },
        ],
      },
    ]);
    expect(confirmations).toMatchObject([{ remapped: 2 }]);
    expect(result).toMatchObject({ ok: true, remapped: 2 });
  });

  it("asks again for what is still missing, and says when a folder matched nothing", async () => {
    const { controller, relocations, restoreRequests } = setup({
      roots: OLD,
      relocateChoices: ["choose", "choose", "skip"],
      folders: ["/elsewhere", "/new/work"],
      existing: [path.join("/new/work", "alpha")],
    });
    await controller.run(WINDOW, await firstListedId(controller));
    expect(relocations).toEqual([
      { total: 2, missing: 2, mapped: 0, noMatch: false },
      { total: 2, missing: 2, mapped: 0, noMatch: true },
      { total: 2, missing: 1, mapped: 1, noMatch: false },
    ]);
    expect(restoreRequests).toMatchObject([
      { remap: [{ from: "/old/home/work/alpha", to: path.join("/new/work", "alpha") }] },
    ]);
  });

  it("restores with the old paths when the user says so, and stops nothing when the user cancels", async () => {
    const skipped = setup({ roots: OLD, relocateChoices: ["skip"] });
    await skipped.controller.run(WINDOW, await firstListedId(skipped.controller));
    expect((skipped.restoreRequests[0] as { remap?: unknown }).remap).toBeUndefined();

    const cancelled = setup({ roots: OLD, relocateChoices: ["cancel"] });
    expect(await cancelled.controller.run(WINDOW, await firstListedId(cancelled.controller))).toMatchObject({
      ok: false,
      reason: "cancelled",
      dataIntact: true,
    });
    expect(cancelled.events).not.toContain("stop");
  });

  it("does not ask when every recorded folder exists here", async () => {
    const { controller, relocations } = setup({ roots: OLD, existing: OLD });
    await controller.run(WINDOW, await firstListedId(controller));
    expect(relocations).toEqual([]);
  });
});

describe("comparing a backup before the confirmation", () => {
  const answered = (result: unknown) => async () => ({ outcome: "checked" as const, result });

  it("compares while the service serves, shows the counts, and binds the restore to them", async () => {
    const made = setup();
    const result = await made.controller.run(WINDOW, await firstListedId(made.controller));
    expect(made.compares).toEqual([
      { source: "/synthetic/backups/good.sqlite", databasePath: DATABASE, after: expect.not.arrayContaining(["stop"]) },
    ]);
    expect(made.compares[0]!.after).not.toContain("confirm");
    expect(made.comparing).toEqual([true, false]);
    expect(made.confirmations).toMatchObject([{ comparison: { kind: "compared", ...COUNTS } }]);
    expect(made.restoreRequests).toMatchObject([{ expected: EXPECTED }]);
    // The keys stay in main: the page is answered without them.
    expect(JSON.stringify(result)).not.toContain(EXPECTED.source);
    expect(JSON.stringify(made.confirmations)).not.toContain(EXPECTED.current);
  });

  it("says why there are no counts, and still binds the restore", async () => {
    const made = setup({
      compare: answered({ status: "not-comparable", reason: "different-lineage", expected: EXPECTED }),
    });
    await made.controller.run(WINDOW, await firstListedId(made.controller));
    expect((made.confirmations[0] as { comparison: unknown }).comparison).toEqual({
      kind: "not-compared",
      reason: "different-lineage",
    });
    expect(made.restoreRequests).toMatchObject([{ expected: EXPECTED }]);
  });

  it("says later changes are not checked when the current database has no key", async () => {
    const unkeyed = { source: EXPECTED.source };
    const made = setup({
      compare: answered({ status: "not-comparable", reason: "other-schema", expected: unkeyed }),
    });
    await made.controller.run(WINDOW, await firstListedId(made.controller));
    expect((made.confirmations[0] as { comparison: unknown }).comparison).toEqual({
      kind: "not-compared",
      reason: "other-schema",
      currentUnchecked: true,
    });
    expect(made.restoreRequests).toMatchObject([{ expected: unkeyed }]);
  });

  it.each([
    ["the child answered that it failed", answered({ status: "failed" })],
    ["the child ran out of time", async () => ({ outcome: "failed", code: "REPAIR_REQUIRED", detail: "" })],
    ["the request threw", () => Promise.reject(new Error("synthetic"))],
  ])("still restores, unbound and without counts, when %s", async (_name, compare) => {
    const made = setup({ compare });
    expect(await made.controller.run(WINDOW, await firstListedId(made.controller))).toMatchObject({ ok: true });
    expect((made.confirmations[0] as { comparison: unknown }).comparison).toEqual({
      kind: "not-compared",
      reason: "timeout",
      currentUnchecked: true,
    });
    expect(made.restoreRequests[0]).not.toHaveProperty("expected");
    expect(made.comparing).toEqual([true, false]);
  });

  it.each([
    ["before an answer", { outcome: "cancelled" }],
    ["as the answer arrives", { outcome: "checked", result: { status: "compared", ...COUNTS, expected: EXPECTED } }],
  ])("changes nothing when cancelled %s, and the choice can be used again", async (_name, outcome) => {
    let cancels = true;
    const made = setup({
      compare: async () => {
        if (cancels) made.controller.cancelCompare(WINDOW);
        return outcome.outcome === "cancelled" && !cancels
          ? { outcome: "checked", result: { status: "failed" } }
          : outcome;
      },
    });
    const id = await firstListedId(made.controller);
    expect(await made.controller.run(WINDOW, id)).toMatchObject({ ok: false, reason: "cancelled", dataIntact: true });
    expect(made.events).not.toContain("confirm");
    expect(made.events).not.toContain("stop");
    expect(made.comparing).toEqual([true, false]);
    cancels = false;
    expect(await made.controller.run(WINDOW, id)).toMatchObject({ ok: true });
  });

  it("ends a window's older comparison when it starts another, and keeps the newer one cancellable", async () => {
    const signals: AbortSignal[] = [];
    const ends: Array<(outcome: unknown) => void> = [];
    const made = setup({
      items: [
        { fileName: "one.sqlite", status: "ok" },
        { fileName: "two.sqlite", status: "ok" },
      ],
      compare: (signal) =>
        new Promise((resolve) => {
          signals.push(signal);
          ends.push(resolve);
          signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }), { once: true });
        }),
    });
    const listed = await made.controller.list(WINDOW);
    if (!listed.ok) throw new Error("not listed");
    const [one, two] = listed.backups.map((backup) => backup.backupId as string);
    const first = made.controller.run(WINDOW, one!);
    await eventually(() => expect(signals).toHaveLength(1));
    const second = made.controller.run(WINDOW, two!);
    await eventually(() => expect(signals).toHaveLength(2));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(await first).toMatchObject({ ok: false, reason: "cancelled" });
    // The page still shows the comparison that runs, with its cancel button.
    expect(made.comparing.at(-1)).toBe(true);
    made.controller.cancelCompare(WINDOW);
    expect(await second).toMatchObject({ ok: false, reason: "cancelled" });
    expect(made.comparing.at(-1)).toBe(false);
  });

  it("cancels only the window that asked", async () => {
    let signal: AbortSignal | undefined;
    const made = setup({
      compare: async (given) => {
        signal = given;
        made.controller.cancelCompare(WINDOW + 1);
        return { outcome: "checked", result: { status: "compared", ...COUNTS, expected: EXPECTED } };
      },
    });
    expect(await made.controller.run(WINDOW, await firstListedId(made.controller))).toMatchObject({ ok: true });
    expect(signal?.aborted).toBe(false);
  });

  it.each([
    ["while it is compared", "compare"],
    ["while the confirmation is open", "confirm"],
    ["ending the comparison without keys", "stopped"],
  ])("replaces nothing when the App changes to another database %s", async (_name, when) => {
    let path = DATABASE;
    const change = (): void => void (path = "/synthetic/data/other.sqlite");
    const made = setup({
      databasePath: () => path,
      ...(when === "confirm" ? { onConfirm: change } : {}),
      compare: async () => {
        if (when !== "confirm") change();
        return when === "stopped"
          ? { outcome: "failed", code: "CHILD_EXITED", detail: "" }
          : { outcome: "checked", result: { status: "compared", ...COUNTS, expected: EXPECTED } };
      },
    });
    const id = await firstListedId(made.controller);
    expect(await made.controller.run(WINDOW, id)).toMatchObject({
      ok: false,
      reason: "preview-changed",
      dataIntact: true,
    });
    expect(made.events).not.toContain("stop");
    expect(made.restoreRequests).toEqual([]);
    // The choice is free again: the next run speaks of the database the App now has.
    expect(await made.controller.run(WINDOW, id)).not.toMatchObject({ reason: "expired" });
  });

  it("brings the service back and says nothing was restored when the comparison no longer holds", async () => {
    const made = setup({ restore: "preview-changed" });
    const result = await made.controller.run(WINDOW, await firstListedId(made.controller));
    expect(result).toMatchObject({ ok: false, reason: "preview-changed", dataIntact: true });
    expect(made.isRunning()).toBe(true);
  });
});

describe("the comparison's words", () => {
  it.each([
    ["zh-TW", "正被其他程式使用"],
    ["en", "another program is using it"],
  ] as const)("does not call a database that is only busy damaged (%s)", (locale, words) => {
    const messages = restoreMessages(locale);
    expect(comparisonText(messages, { kind: "not-compared", reason: "current-unreadable" })).toContain(words);
  });

  it.each(["zh-TW", "en"] as const)("shows counts or a reason, never a 0 for neither (%s)", (locale) => {
    const messages = restoreMessages(locale);
    const counted = comparisonText(messages, { kind: "compared", onlyCurrent: 4, onlyBackup: 5, stateChanged: 6 });
    expect(counted.split("\n")).toHaveLength(4);
    expect(counted).toContain("4");
    expect(counted).toContain("5");
    expect(counted).toContain("6");
    expect(counted).not.toContain("{");
    const reasons = ["no-current", "current-unreadable", "other-schema", "different-lineage", "timeout"] as const;
    const lines = reasons.map((reason) => comparisonText(messages, { kind: "not-compared", reason }));
    expect(new Set(lines).size).toBe(reasons.length);
    for (const line of lines) expect(line).not.toMatch(/\d|\{/);
    const warning = messages.comparisonUnchecked;
    expect(warning.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(warning);
    const unkeyed = comparisonText(messages, { kind: "not-compared", reason: "other-schema", currentUnchecked: true });
    expect(unkeyed).toContain(warning);
    expect(
      comparisonText(messages, {
        kind: "compared",
        onlyCurrent: 0,
        onlyBackup: 0,
        stateChanged: 0,
        currentUnchecked: true,
      }),
    ).toContain(warning);
  });
});
