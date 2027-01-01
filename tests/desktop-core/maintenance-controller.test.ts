/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createMaintenance, maintenanceFailureOf } from "../../apps/desktop/src/main/maintenance.js";
import {
  maintenanceFailureText,
  maintenanceMessages,
  maintenanceSuccessText,
  reclaimableText,
} from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import { nextTask } from "../helpers/waits.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const DATABASE = "/synthetic/data/work-intelligence.sqlite";

type ChildStatus =
  | "ok"
  | "in-use"
  | "missing"
  | "invalid"
  | "integrity-failed"
  | "backup-failed"
  | "needs-recovery"
  | "needs-migration"
  | "failed";

interface Setup {
  readonly noDatabase?: boolean;
  readonly operation?: boolean;
  readonly agents?: boolean;
  readonly confirm?: boolean;
  readonly child?: ChildStatus;
  readonly noVerdict?: boolean;
  readonly startFails?: boolean;
  readonly stepNeverRuns?: boolean;
  readonly fingerprints?: readonly [string | null, string | null];
  /** A real file, fingerprinted as the product does. */
  readonly database?: string;
  readonly onChild?: () => void;
  readonly onConfirm?: () => void;
  /** The App's database path, read at each use. */
  readonly databasePath?: () => string;
  readonly onRestart?: () => void;
}

const directories: string[] = [];
const connections: DatabaseSync[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function walDatabase(): string {
  const directory = makeTemporaryDirectory("wi-maintenance-wal-");
  directories.push(directory);
  const file = join(directory, "work.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE rows (value TEXT);");
  database.close();
  return file;
}

/** A commit that stays in `-wal`, as a serving backend's does: the connection is left open. */
function writeBesideMainFile(file: string): void {
  const database = new DatabaseSync(file);
  connections.push(database);
  database.exec("INSERT INTO rows VALUES ('repaired')");
}

function setup(options: Setup = {}) {
  const events: string[] = [];
  const requests: Array<Record<string, unknown>> = [];
  let running: { port: number } | undefined = { port: 43_100 };
  let fingerprintCalls = 0;
  const state = {
    busy: false,
    busyAction: null as string | null,
    locale: "en" as const,
    databasePath: () => (options.noDatabase ? null : (options.databasePath?.() ?? options.database ?? DATABASE)),
    backupDirectory: () => null,
    touch: () => events.push("touch"),
  };
  const controller = createMaintenance({
    state: state as never,
    coordinator: { current: () => (options.operation ? ({ kind: "restore" } as never) : null) },
    supervisor: {
      get running() {
        return running as never;
      },
      queryActivity: async () => ({ status: "known" as const, busy: [], pendingImport: false }),
      queryMaintenanceHint: async () => ({
        status: "known" as const,
        reclaimableBytes: 8_000_000,
        databaseBytes: 20_000_000,
        suggest: true,
        last: { status: "completed" as const, at: "2026-01-02T03:04:05.000Z" },
      }),
      maintainDatabase: async (request: Record<string, unknown>) => {
        events.push(`maintain:${String(request.mode)}`);
        requests.push(request);
        options.onChild?.();
        if (options.noVerdict) return { outcome: "unknown" as const, code: "CHILD_EXITED", detail: "ended" } as never;
        const status = options.child ?? "ok";
        return {
          outcome: "checked" as const,
          result: {
            type: "maintain-result",
            mode: request.mode,
            status,
            ...(status === "ok" && request.mode === "maintain"
              ? { backupFileName: "before-maintenance.sqlite", reclaimedBytes: 4_000_000 }
              : {}),
          },
        } as never;
      },
    },
    backend: {
      maintainWhileStopped: (async (work: (context: unknown) => Promise<unknown>) => {
        if (options.stepNeverRuns) return { ok: false as const, code: "RUNTIME_INSTALL_FAILED" };
        events.push("stop");
        running = undefined;
        try {
          await work({ markMigrationStarted: async () => undefined });
        } catch {
          return { ok: false as const, code: "REPAIR_REQUIRED" };
        }
        if (options.startFails) return { ok: false as const, code: "DB_OFFLINE" };
        events.push("start");
        running = { port: 43_100 };
        return { ok: true as const };
      }) as never,
      start: async () => {
        events.push("restart");
        options.onRestart?.();
        running = { port: 43_100 };
        return { ok: true as const };
      },
      presenter: () => ({ clear: () => undefined, present: () => undefined }) as never,
      recovery: { cancel: () => events.push("cancel-retry"), handleFailure: () => undefined } as never,
    },
    agentsRunning: async () => options.agents === true,
    confirm: async () => {
      events.push("confirm");
      options.onConfirm?.();
      return options.confirm !== false;
    },
    backupsChanged: () => events.push("backups"),
    changed: () => events.push("changed"),
    ...(options.database
      ? {}
      : {
          fingerprint: () => {
            const pair = options.fingerprints ?? ["a", "a"];
            return pair[Math.min(fingerprintCalls++, 1)] ?? null;
          },
        }),
    log: () => undefined,
  });
  return { controller, events, requests, state };
}

describe("maintenance controller: refusals stop nothing", () => {
  it("refuses without a database, while an operation runs, and while an Agent is connected", async () => {
    expect(await setup({ noDatabase: true }).controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "no-database",
    });
    const busy = setup({ operation: true });
    expect(await busy.controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "busy",
      busy: { source: "operation", operation: "restore" },
    });
    const agents = setup({ agents: true });
    expect(await agents.controller.run("maintain")).toMatchObject({ ok: false, reason: "agents-running" });
    for (const run of [busy, agents]) expect(run.events).not.toContain("stop");
  });

  it("refuses while another page action holds the lock, and asks first: a cancelled confirmation stops nothing", async () => {
    const held = setup();
    held.state.busy = true;
    expect(await held.controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "busy",
      busy: { source: "page-action" },
    });
    const declined = setup({ confirm: false });
    expect(await declined.controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "cancelled",
      dataIntact: true,
    });
    expect(declined.events).toEqual(["confirm"]);
  });
});

describe("maintenance controller: a run", () => {
  it("does not maintain the old database when the App changed to another while the confirmation was open", async () => {
    let path = DATABASE;
    const run = setup({ databasePath: () => path, onConfirm: () => (path = "/synthetic/data/other.sqlite") });
    expect(await run.controller.run("maintain")).toMatchObject({ ok: false, reason: "cancelled", dataIntact: true });
    expect(run.requests).toEqual([]);
    expect(run.events).not.toContain("stop");
  });

  it("stops, maintains (which backs up first), starts again and reports the backup and the saved space", async () => {
    const run = setup();
    expect(await run.controller.run("maintain")).toEqual({
      ok: true,
      mode: "maintain",
      backupFileName: "before-maintenance.sqlite",
      reclaimedBytes: 4_000_000,
    });
    expect(
      run.events.filter((event) =>
        ["confirm", "cancel-retry", "stop", "maintain:maintain", "start", "backups"].includes(event),
      ),
    ).toEqual(["confirm", "cancel-retry", "stop", "maintain:maintain", "start", "backups"]);
    expect(run.state.busy).toBe(false);
    expect(run.state.busyAction).toBeNull();
  });

  it("brings the backend back on the unchanged database when the work was refused", async () => {
    for (const [child, reason] of [
      ["in-use", "in-use"],
      ["backup-failed", "backup-failed"],
      ["invalid", "invalid"],
    ] as const) {
      const run = setup({ child });
      expect(await run.controller.run("maintain")).toMatchObject({
        ok: false,
        reason,
        dataIntact: true,
        backendRunning: true,
      });
      expect(run.events).toContain("restart");
    }
  });

  it("does not claim intact data after an integrity failure, and says so when the service cannot start again", async () => {
    expect(await setup({ child: "integrity-failed" }).controller.run("maintain")).toMatchObject({
      reason: "integrity-failed",
      dataIntact: false,
    });
    expect(await setup({ startFails: true }).controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "start-failed",
      dataIntact: false,
      backendRunning: false,
    });
  });

  it("calls the data intact when the step never ran, and brings the service back if it is not running", async () => {
    const run = setup({ stepNeverRuns: true });
    expect(await run.controller.run("maintain")).toMatchObject({
      ok: false,
      reason: "failed",
      dataIntact: true,
      backendRunning: true,
    });
    expect(run.requests).toEqual([]);
  });

  it("with no verdict, calls the data unchanged only when the file is provably the same", async () => {
    expect(await setup({ noVerdict: true, fingerprints: ["a", "a"] }).controller.run("maintain")).toMatchObject({
      reason: "failed",
      dataIntact: true,
    });
    expect(await setup({ noVerdict: true, fingerprints: ["a", "b"] }).controller.run("maintain")).toMatchObject({
      reason: "outcome-unknown",
      dataIntact: false,
    });
  });
});

describe("maintenance controller: nothing changed is said only of an unchanged file", () => {
  it("does not say it when the restart wrote to the database, though the work was refused", async () => {
    const database = walDatabase();
    const run = setup({ child: "needs-migration", database, onRestart: () => writeBesideMainFile(database) });
    expect(await run.controller.run("maintain")).toMatchObject({ reason: "needs-migration", dataIntact: false });
  });

  it("says it when neither the refused work nor the restart wrote", async () => {
    const run = setup({ child: "needs-migration", database: walDatabase() });
    expect(await run.controller.run("maintain")).toMatchObject({ reason: "needs-migration", dataIntact: true });
  });

  it("does not say it of a silent child that only wrote beside the main file", async () => {
    const database = walDatabase();
    const run = setup({ noVerdict: true, database, onChild: () => writeBesideMainFile(database) });
    expect(await run.controller.run("maintain")).toMatchObject({ reason: "outcome-unknown", dataIntact: false });
  });

  it.each([
    ["integrity-failed", ["a", "a"]],
    ["missing", [null, null]],
  ] as const)("does not reassure after a check that answered %s", async (child, fingerprints) => {
    expect(await setup({ child, fingerprints }).controller.run("check")).toMatchObject({ dataIntact: false });
  });
});

describe("maintenance controller: the read-only check", () => {
  it("runs beside the serving backend without asking or stopping, and remembers its answer", async () => {
    const run = setup();
    expect(await run.controller.run("check")).toEqual({ ok: true, mode: "check" });
    expect(run.events).not.toContain("stop");
    expect(run.events).not.toContain("confirm");
    expect(run.controller.section().check).toMatchObject({ ok: true });
    const bad = setup({ child: "integrity-failed" });
    expect(await bad.controller.run("check")).toMatchObject({ ok: false, reason: "integrity-failed" });
    expect(bad.controller.section().check).toMatchObject({ ok: false });
  });
});

describe("maintenance controller: the section", () => {
  it("answers at once, then shows the free space and the last run once the backend has answered", async () => {
    const run = setup();
    expect(run.controller.section()).toMatchObject({ reclaimableBytes: null, suggest: false, last: null });
    await nextTask();
    expect(run.controller.section()).toMatchObject({
      reclaimableBytes: 8_000_000,
      databaseBytes: 20_000_000,
      suggest: true,
      last: { status: "completed" },
    });
    expect(run.events).toContain("changed");
  });
});

describe("maintenance beside an unfinished change", () => {
  it.each(["maintain", "check"] as const)(
    "%s: the child's refusal reaches the page as needs-recovery, with the data untouched",
    async (mode) => {
      const run = setup({ child: "needs-recovery" });
      const result = await run.controller.run(mode);
      expect(result).toMatchObject({ ok: false, mode, reason: "needs-recovery", dataIntact: true });
      const text = maintenanceMessages("zh-TW");
      expect(maintenanceFailureText(text, "zh-TW", result as never)).toContain(text.needsRecovery);
    },
  );
});

describe("maintenance texts", () => {
  it("maps every child status, and says what happened to the data", () => {
    expect(maintenanceFailureOf({ outcome: "failed", code: "X", detail: "" } as never)).toBe("failed");
    const text = maintenanceMessages("en");
    expect(
      maintenanceFailureText(text, "en", {
        ok: false,
        mode: "maintain",
        reason: "agents-running",
        dataIntact: true,
        backendRunning: true,
      }),
    ).toContain(text.dataIntact);
    expect(
      maintenanceFailureText(text, "en", {
        ok: false,
        mode: "maintain",
        reason: "failed",
        dataIntact: false,
        backendRunning: false,
      }),
    ).toContain(text.notRunning);
    expect(
      maintenanceSuccessText(text, {
        ok: true,
        mode: "maintain",
        backupFileName: "b.sqlite",
        reclaimedBytes: 2_000_000,
      }),
    ).toContain("b.sqlite");
    expect(reclaimableText(maintenanceMessages("zh-TW"), 8_000_000, true)).toContain("建議整理");
  });

  it("names a database this user cannot write as its own reason, not as an unreadable file", () => {
    const reason = maintenanceFailureOf({
      outcome: "checked",
      result: { mode: "maintain", status: "read-only" },
    } as never);
    expect(reason).toBe("read-only");
    for (const locale of ["zh-TW", "en"] as const) {
      const text = maintenanceMessages(locale);
      const shown = maintenanceFailureText(text, locale, {
        ok: false,
        mode: "maintain",
        reason: "read-only",
        dataIntact: true,
        backendRunning: true,
      });
      expect(shown).toContain(text.readOnly);
      expect(shown).not.toContain(text.invalid);
      expect(text.readOnly).not.toBe(text.invalid);
    }
  });
});
