/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageRisk } from "../../packages/desktop-core/src/index.js";
// The main-process modules read the built package, so the journal comes from the same build (one class, one type).
import {
  InMemoryOperationJournalStore,
  OperationJournal,
  restoreMessages,
  setupMessages,
  shellMessages,
} from "../../packages/desktop-core/dist/index.js";
import { LATEST_SCHEMA_VERSION, repairStoredTimes, WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { inspectBackups, restoreFromBackup } from "../../apps/server/src/backup-restore.js";
import { copyDatabaseConsistently } from "../../apps/server/src/database-copy.js";

// The way out of a restore refused for its location (#666), with the real restore, copy and check on real files.
// Stood in for: Electron, the process between them and the App, and the start of the service.

const place = vi.hoisted(() => ({ data: "" }));
vi.mock("electron", () => ({ app: {}, dialog: { showMessageBox: vi.fn() } }));
vi.mock("../../apps/desktop/src/main/settings.js", () => ({
  defaultSettings: () => ({ desired: { databasePath: join(place.data, "work-intelligence.sqlite") } }),
}));

const { createCopyAndSwitch } = await import("../../apps/desktop/src/main/local-copy.js");
const { createRestore } = await import("../../apps/desktop/src/main/restore.js");
const { createRestoreToLocal } = await import("../../apps/desktop/src/main/restore-to-local.js");

const OLD = 46;
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "upgrade", `schema-${OLD}.sqlite`);
const WINDOW = 1;
const text = restoreMessages("en");
const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Setup {
  /** The backup the user picks; without it, one of schema 46. */
  readonly backup?: (path: string) => void;
  /** The verdict on the App's own data folder, by how often it was asked. */
  readonly localRisk?: (asked: number) => StorageRisk;
  readonly answerLost?: boolean;
  copyAnswerLost?: boolean;
  readonly noIdentity?: boolean;
  readonly startFails?: boolean;
}

/** A database in a synced folder, a backup beside it, and an App data folder that was never made. */
function world(options: Setup = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-to-local-")));
  directories.push(root);
  place.data = join(root, "app", "data");
  const databasePath = join(root, "synced", "work-intelligence.sqlite");
  const backup = join(root, "backups", "backup.sqlite");
  for (const path of [databasePath, backup]) mkdirSync(dirname(path));
  copyFileSync(FIXTURE, databasePath);
  copyFileSync(FIXTURE, backup);
  options.backup?.(backup);
  const events: string[] = [];
  const starts: Array<Record<string, unknown>> = [];
  let serving = true;
  let asked = 0;
  const classify = async (path: string) => {
    const local = path.startsWith(place.data);
    if (local) asked += 1;
    const risk: StorageRisk = local ? (options.localRisk?.(asked) ?? "none") : "cloud-sync";
    return { risk, evidence: [], symlinked: false };
  };
  const supervisor = {
    get running() {
      return serving ? { port: 1 } : undefined;
    },
    queryActivity: async () => ({ status: "known", busy: [], pendingImport: false }),
    inspectBackups: async (request: Parameters<typeof inspectBackups>[0]) => ({
      outcome: "checked",
      result: inspectBackups(request),
    }),
    restoreDatabase: async (request: Parameters<typeof restoreFromBackup>[0]) => {
      events.push("restore");
      const result = restoreFromBackup(request);
      if (options.noIdentity && result.status === "ok") delete (result as { identity?: unknown }).identity;
      return options.answerLost ? { outcome: "unknown", code: "CHILD_EXITED" } : { outcome: "checked", result };
    },
    copyDatabase: async (source: string, target: string) => {
      events.push("copy");
      const result = { type: "copy-result", ...(await copyDatabaseConsistently(source, target)) };
      return options.copyAnswerLost ? { outcome: "unknown", code: "CHILD_EXITED" } : { outcome: "checked", result };
    },
  };
  const backend = {
    start: async (kind: string, override?: Record<string, unknown>) => {
      events.push(`start ${kind}`);
      if (override) starts.push(override);
      serving = kind === "restart" || !options.startFails;
      return serving ? { ok: true } : { ok: false, code: "DB_PERMISSION" };
    },
    presenter: () => ({ clear: () => undefined, present: () => undefined }),
    recovery: { cancel: () => undefined },
    restoreWhileStopped: async () => {
      events.push("stop");
      return { ok: false, code: "REPAIR_REQUIRED" };
    },
  };
  const state = {
    busy: false,
    busyAction: null,
    locale: "en",
    owner: "EXTERNAL",
    databasePath: () => databasePath,
    backupDirectory: () => null,
    updateSettings: async () => undefined,
    touch: () => undefined,
  };
  const journal = new OperationJournal(new InMemoryOperationJournalStore());
  const shared = { state, backend, supervisor, log: () => undefined };
  const restore = createRestore({
    ...shared,
    coordinator: { current: () => null },
    storage: { classify },
    agentsRunning: async () => false,
    chooseFile: async () => backup,
    confirm: async () => {
      events.push("confirm");
      return true;
    },
    backupsChanged: () => undefined,
    toLocal: createRestoreToLocal({
      ...shared,
      window: { window: () => null },
      storage: { classify },
      prepareRuntime: async () => undefined,
      autoConfirm: true,
      journal,
      copyAndSwitch: createCopyAndSwitch({
        ...shared,
        paths: { settingsFile: "" },
        info: { snapshot: async () => ({}) },
        success: { opens: () => 0, finish: () => undefined },
        stopForCopy: async () => true,
      } as never),
    } as never),
  } as never);
  const pick = async (): Promise<string> => {
    const picked = await restore.pick(WINDOW);
    if (!picked.ok) throw new Error(`the backup was not accepted: ${picked.reason}`);
    return picked.backup.backupId!;
  };
  const before = [databasePath, backup].map((path) => readFileSync(path));
  return {
    backup,
    databasePath,
    events,
    starts,
    journal,
    restore,
    pick,
    /** Walks the way out from a fresh choice of the backup. */
    leave: async () => restore.runToLocal(WINDOW, await pick()),
    made: () => (existsSync(place.data) ? readdirSync(place.data).filter((name) => name.endsWith(".sqlite")) : []),
    local: join(place.data, "work-intelligence-local.sqlite"),
    /** The database in use and the backup hold the bytes they held. */
    untouched: () => [databasePath, backup].every((path, index) => readFileSync(path).equals(before[index]!)),
  };
}

function one(path: string, sql: string): Record<string, unknown> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).get() as Record<string, unknown>;
  } finally {
    db.close();
  }
}

const versionOf = (path: string) => one(path, "SELECT MAX(version) AS version FROM schema_migrations").version;
const databaseIdOf = (path: string) => one(path, "SELECT database_id AS id FROM change_revisions").id;

function damageTimes(path: string): void {
  const db = new DatabaseSync(path);
  db.exec(
    "UPDATE projects SET created_at = '2026-02-30T12:00:00.000Z' WHERE rowid = (SELECT MIN(rowid) FROM projects)",
  );
  db.close();
}

describe("a restore refused for its location", () => {
  it("is said before anything is asked or stopped, and the same backup then goes to a new local database", async () => {
    const at = world();
    const id = await at.pick();
    expect(await at.restore.run(WINDOW, id)).toMatchObject({
      ok: false,
      reason: "migration-blocked-by-storage",
      dataIntact: true,
      backendRunning: true,
    });
    expect(at.events).toEqual([]);
    expect(text.migrationBlocked).toContain(shellMessages("en").actionCopyAndMigrate);

    // The App's data folder does not exist yet, which a restore on its own refuses.
    expect(existsSync(place.data)).toBe(false);
    const left = await at.restore.runToLocal(WINDOW, id);
    expect(left).toMatchObject({ ok: true, message: expect.stringContaining("work-intelligence-local.sqlite") });
    expect(at.made()).toEqual(["work-intelligence-local.sqlite"]);
    expect(versionOf(at.local)).toBe(LATEST_SCHEMA_VERSION);
    expect(at.starts).toMatchObject([{ databasePath: at.local, allowSchemaMigration: true }]);
    expect(at.untouched()).toBe(true);
    expect(await at.journal.findInProgress()).toBeNull();
    // Used up: the backup is not restored a second time by the same click.
    expect(await at.restore.runToLocal(WINDOW, id)).toEqual({ ok: false, message: text.expired });
  });

  it("keeps the choice when the way out fails too", async () => {
    const at = world({ startFails: true });
    const id = await at.pick();
    const failed = await at.restore.runToLocal(WINDOW, id);
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
    expect(at.made()).toEqual(["work-intelligence-local.sqlite"]);
    expect(at.events).toEqual(["restore", "start change-db", "start restart"]);
    // The choice is still there: a second try makes a file of its own and names it.
    const again = await at.restore.runToLocal(WINDOW, id);
    expect(again.message).toContain("work-intelligence-local-2.sqlite");
    expect(at.made()).toHaveLength(2);
  });
});

describe("the database the way out makes", () => {
  it("has an identity of its own: a save against what a page read before is stale", async () => {
    let before = "";
    let sessionId = "";
    const at = world({
      backup: (path) => {
        const live = `${path}.live`;
        const store = new WorkIntelligenceStore(live);
        const project = store.addProject("Local", join(dirname(path), "project"));
        store.updateProject(project.id, { status: "tracked" });
        const made = store.finalizeSession({
          projectRoot: join(dirname(path), "project"),
          idempotencyKey: "local",
          title: "Local",
          summary: "Synthetic.",
          completedAt: "2031-03-01T00:00:00.000Z",
          changedFiles: ["src/a.ts"],
          verification: { status: "passed" },
        } as never) as unknown as { session: { id: string } };
        sessionId = made.session.id;
        before = (store.getSessionById(sessionId) as unknown as { writeRevision: string }).writeRevision;
        rmSync(path);
        store.exportTo(path);
        store.close();
      },
    });
    expect(await at.leave()).toMatchObject({ ok: true });
    expect(databaseIdOf(at.local)).not.toBe(databaseIdOf(at.backup));
    const store = new WorkIntelligenceStore(at.local);
    stores.push(store);
    const save = store.saveSessionEdits(
      {
        sessionId,
        idempotencyKey: "stale",
        baseVersion: before,
        title: "Saved over",
      } as never,
      "web",
    );
    expect(save).toMatchObject({ outcome: "session_edits_stale" });
  });
});

describe("a way out that does not finish", () => {
  it("says no file may be left when the App's folder cannot be made", async () => {
    // From the judgement right before the write on, a file is where the App's own folder would be made.
    const at = world({
      localRisk: (asked) => {
        if (asked === 2) writeFileSync(dirname(place.data), "");
        return "none";
      },
    });
    const left = await at.leave();
    expect(left).toEqual({ ok: false, message: setupMessages("en").copyErrors["copy-failed"] });
    expect(at.events).toEqual([]);
  });

  it.each([
    ["the restore brings no identity back", { noIdentity: true }],
    ["no answer came though the file was made", { answerLost: true }],
  ] as const)("keeps the file and names it when %s", async (_name, options) => {
    const at = world(options);
    expect(await at.leave()).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
    expect(at.events).toEqual(["restore"]);
    expect(at.made()).toEqual(["work-intelligence-local.sqlite"]);
    expect(at.untouched()).toBe(true);
    expect(await at.journal.findInProgress()).toBeNull();
  });

  // Asked before the confirmation (1), before the write (2) and before the start (3).
  it.each([
    [2, []],
    [3, ["restore"]],
  ] as const)("the App's folder becomes a place no database is updated in, at judgement %i", async (from, events) => {
    const at = world({ localRisk: (asked) => (asked >= from ? "cloud-sync" : "none") });
    const refused = setupMessages("en").copyErrors["target-risky"];
    const written = events.length > 0;
    const message = written
      ? `${refused} ${setupMessages("en").copyLeftBehind.replace("{copy}", () => at.local)}`
      : refused;
    expect(await at.leave()).toEqual({ ok: false, message });
    expect(at.events).toEqual(events);
    expect(at.made()).toEqual(written ? ["work-intelligence-local.sqlite"] : []);
    expect(await at.journal.findInProgress()).toBeNull();
  });
});

describe("a backup that cannot be upgraded anywhere", () => {
  it("one with times this version cannot keep is copied as it is, and once repaired is restored where it was refused", async () => {
    const at = world({ backup: damageTimes });
    const left = await at.leave();
    expect(left).toEqual({ ok: false, message: text.toLocalKept.replace("{copy}", () => at.local) });
    expect(at.events).toEqual(["restore", "copy"]);
    expect(versionOf(at.local)).toBe(OLD);
    expect(at.untouched()).toBe(true);
    expect(await at.journal.findInProgress()).toBeNull();

    // The steps of the message: the times are given on the copy, which updates it, and the copy is then the backup.
    const read = { read: "2026-02-30T12:00:00.000Z", as: "2026-03-02T12:00:00.000Z" };
    const { remaining } = repairStoredTimes({ databasePath: at.local });
    expect(remaining.map((finding) => finding.value)).toEqual([read.read]);
    expect(repairStoredTimes({ databasePath: at.local, readings: [read] }).upgraded).toBe(true);
    const restored = restoreFromBackup({ source: at.local, databasePath: at.databasePath, upgradeAllowedAt: null });
    expect(restored).toMatchObject({ status: "ok", schemaVersion: LATEST_SCHEMA_VERSION });
  });

  it("one copied as it is without an answer is told of by its name (R5)", async () => {
    const at = world({ backup: damageTimes, copyAnswerLost: true });
    const left = await at.leave();
    expect(existsSync(at.local)).toBe(true);
    expect(left).toMatchObject({ ok: false, message: expect.stringContaining(at.local) });
  });

  it("every message about those times says how they are repaired", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = [
        restoreMessages(locale).stopped.DATABASE_UNREADABLE_TIMES,
        restoreMessages(locale).toLocalKept,
        setupMessages(locale).copyKeptForRepair,
      ];
      for (const message of messages) {
        expect(message).toContain("WORK_INTELLIGENCE_DB");
        expect(message).toContain("repair-instants");
      }
    }
  });
});
