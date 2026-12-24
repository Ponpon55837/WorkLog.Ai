/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { StorageRisk } from "../../packages/desktop-core/src/index.js";
// The main-process module reads the built package, so the journal comes from the same build (one class, one type).
import {
  COPY_FILE_DETAIL,
  InMemoryOperationJournalStore,
  OperationJournal,
  type OperationRecord,
} from "../../packages/desktop-core/dist/index.js";

// Only `app` and `dialog` of Electron are read by these modules, and neither runs here.
vi.mock("electron", () => ({ app: {}, dialog: { showMessageBox: vi.fn() } }));

const { createCopyRunner, createLocalCopy, uniqueCopyTarget } =
  await import("../../apps/desktop/src/main/local-copy.js");

const IDENTITY = { realPath: "/synthetic/local/copy.sqlite", fileId: { device: "1", inode: "2" }, lineageId: "l" };

describe("the name of the copy", () => {
  it("is the first name nothing uses, counting the database and its WAL and shared-memory files", () => {
    const folder = join("/synthetic", "data");
    const name = (file: string) => join(folder, file);
    const taken = new Set<string>();
    expect(uniqueCopyTarget(folder, (path) => taken.has(path))).toBe(name("work-intelligence-local.sqlite"));
    taken.add(name("work-intelligence-local.sqlite"));
    expect(uniqueCopyTarget(folder, (path) => taken.has(path))).toBe(name("work-intelligence-local-2.sqlite"));
    taken.add(name("work-intelligence-local-2.sqlite-wal"));
    taken.add(name("work-intelligence-local-3.sqlite-shm"));
    expect(uniqueCopyTarget(folder, (path) => taken.has(path))).toBe(name("work-intelligence-local-4.sqlite"));
    // issue 677: a rollback journal left there would be applied to the new copy on its first writable open.
    taken.add(name("work-intelligence-local-4.sqlite-journal"));
    expect(uniqueCopyTarget(folder, (path) => taken.has(path))).toBe(name("work-intelligence-local-5.sqlite"));
  });

  it.skipIf(process.platform === "win32")("passes over a link to nothing, which the publish would refuse", () => {
    const folder = mkdtempSync(join(tmpdir(), "wi-copy-target-"));
    try {
      symlinkSync(join(folder, "nothing"), join(folder, "work-intelligence-local.sqlite"));
      expect(uniqueCopyTarget(folder)).toBe(join(folder, "work-intelligence-local-2.sqlite"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

interface RunnerSetup {
  readonly targetRisk?: StorageRisk;
  /** From which judgement of the target on it is a synced folder. */
  readonly riskyFrom?: number;
  /** The child's reply to the copy; without it, a verified copy. */
  readonly reply?: Record<string, unknown>;
  readonly removal?: "removed" | "kept" | "failed" | "absent";
  /** A start on the target was verified in this run. */
  readonly served?: boolean;
}

function runnerHarness(options: RunnerSetup = {}) {
  const events: string[] = [];
  const classified: string[] = [];
  const copyRequests: Array<[string, string]> = [];
  const removed: Array<{ target: string; identity: unknown }> = [];
  const openRecords: OperationRecord[] = [];
  const journal = new OperationJournal(new InMemoryOperationJournalStore());
  const runner = createCopyRunner({
    journal,
    state: { locale: "en", owner: "EXTERNAL" } as never,
    window: { window: () => null } as never,
    backend: {
      recovery: { cancel: () => events.push("cancel-retry") },
      served: () => options.served ?? false,
    } as never,
    supervisor: {
      copyDatabase: async (source: string, target: string) => {
        copyRequests.push([source, target]);
        const open = await journal.findInProgress();
        if (open) {
          openRecords.push(open);
          events.push("journaled");
        }
        return (
          options.reply ?? { outcome: "checked", result: { type: "copy-result", status: "ok", identity: IDENTITY } }
        );
      },
      removeDatabase: async (target: string, identity: unknown) => {
        removed.push({ target, identity });
        return options.removal ?? "removed";
      },
    } as never,
    storage: {
      classify: async (path: string) => {
        classified.push(path);
        const moved = options.riskyFrom !== undefined && classified.length >= options.riskyFrom;
        return { risk: moved ? "cloud-sync" : (options.targetRisk ?? "none"), evidence: [], symlinked: false };
      },
    } as never,
    prepareRuntime: async () => undefined,
    autoConfirm: true,
    log: () => undefined,
  });
  return { runner, events, classified, copyRequests, removed, journal, openRecords };
}

describe("the target folder of the copy", () => {
  it.each(["network", "removable", "cloud-sync"] as const)(
    "refuses a folder on %s storage, before asking anything",
    async (risk) => {
      const { runner, events, classified, copyRequests } = runnerHarness({ targetRisk: risk });
      const switched = vi.fn();
      expect(await runner("/synthetic/source.sqlite", switched)).toMatchObject({
        ok: false,
        failure: "target-risky",
        errorCode: "COPY_TARGET_RISKY",
      });
      expect(classified).toHaveLength(1);
      expect(copyRequests).toEqual([]);
      expect(switched).not.toHaveBeenCalled();
      expect(events).toEqual([]);
    },
  );

  it.each(["none", "unknown"] as const)("goes on when the folder is %s", async (risk) => {
    const { runner, copyRequests } = runnerHarness({ targetRisk: risk });
    expect(await runner("/synthetic/source.sqlite", async () => ({ ok: true }))).toMatchObject({ ok: true });
    expect(copyRequests).toHaveLength(1);
  });

  it("journals the copy path before copying and closes the record afterwards (L-10)", async () => {
    const done = runnerHarness();
    await done.runner("/synthetic/source.sqlite", async () => ({ ok: true }));
    expect(done.events).toContain("journaled");
    const open = done.openRecords[0]!;
    expect(open.details?.[COPY_FILE_DETAIL]).toBe(done.copyRequests[0]?.[1]);
    // 1.7.36 removes, by path, the file an open record names `copyPath`, so that key is never written again (#666).
    expect(open.details).not.toHaveProperty("copyPath");
    expect(await done.journal.get(open.operationId)).toMatchObject({ kind: "change-db", status: "completed" });
    expect(await done.journal.findInProgress()).toBeNull();

    const failed = runnerHarness();
    await failed.runner("/synthetic/source.sqlite", async () => ({ ok: false, busy: false, code: "X" }) as never);
    expect(await failed.journal.get(failed.openRecords[0]!.operationId)).toMatchObject({ status: "failed" });
  });

  it("cancels a pending automatic retry only once the user confirmed the copy", async () => {
    const confirmed = runnerHarness();
    await confirmed.runner("/synthetic/source.sqlite", async () => ({ ok: true }));
    expect(confirmed.events).toEqual(["cancel-retry", "journaled"]);
  });
});

/** The file of a copy that was not switched to, and the place it is updated in (#666). */
describe("a copy the App does not switch to", () => {
  const refusal = { ok: false, code: "DB_PERMISSION" } as const;

  it.each([
    ["the child gave no answer", { outcome: "unknown", code: "CHILD_EXITED" }, true],
    ["the copy failed", { outcome: "checked", result: { type: "copy-result", status: "failed" } }, false],
    ["the copy has no identity", { outcome: "checked", result: { type: "copy-result", status: "ok" } }, true],
  ])("is not removed when %s, and is told of if a file may be there", async (_why, reply, told) => {
    const { runner, removed, copyRequests, journal } = runnerHarness({ reply });
    const switched = vi.fn();
    const result = await runner("/synthetic/source.sqlite", switched);
    expect(result).toMatchObject({ ok: false });
    expect((result as { leftCopy?: string }).leftCopy).toBe(told ? copyRequests[0]![1] : undefined);
    expect(switched).not.toHaveBeenCalled();
    expect(removed).toEqual([]);
    expect(await journal.findInProgress()).toBeNull();
  });

  it("is removed by its identity when the start on it fails", async () => {
    const { runner, removed, copyRequests } = runnerHarness();
    const result = await runner("/synthetic/source.sqlite", async () => refusal);
    expect(removed).toEqual([{ target: copyRequests[0]![1], identity: IDENTITY }]);
    expect(result).not.toHaveProperty("leftCopy");
  });

  it("stays once a start on it was verified, whatever failed afterwards", async () => {
    const { runner, removed, copyRequests, journal } = runnerHarness({ served: true });
    const result = await runner("/synthetic/source.sqlite", async () => refusal);
    expect(result).toMatchObject({ ok: false, leftCopy: copyRequests[0]![1] });
    expect(removed).toEqual([]);
    expect(await journal.findInProgress()).toBeNull();
  });

  it("is never removed when another program took the name first", async () => {
    const reply = { outcome: "checked", result: { type: "copy-result", status: "target-exists" } };
    const { runner, removed } = runnerHarness({ reply });
    expect(await runner("/synthetic/source.sqlite", vi.fn())).toMatchObject({ failure: "target-exists" });
    expect(removed).toEqual([]);
  });

  it.each(["kept", "failed"] as const)("is told of when the removal answers %s", async (removal) => {
    const { runner, removed, journal, copyRequests } = runnerHarness({ removal });
    const result = await runner("/synthetic/source.sqlite", async () => refusal);
    expect(removed).toEqual([{ target: copyRequests[0]![1], identity: IDENTITY }]);
    expect(result).toMatchObject({ leftCopy: copyRequests[0]![1] });
    expect(await journal.findInProgress()).toBeNull();
  });

  it("stays when its times have to be repaired, and the result names it", async () => {
    const { runner, removed, journal, copyRequests } = runnerHarness();
    const result = await runner("/synthetic/source.sqlite", async () => ({
      ok: false,
      code: "SCHEMA_TIMES_UNREADABLE",
    }));
    expect(result).toMatchObject({ ok: false, keptCopy: copyRequests[0]![1] });
    expect(removed).toEqual([]);
    expect(await journal.findInProgress()).toBeNull();
  });

  it.each([
    ["before the write", 2, 0, 0],
    ["between the write and the start", 3, 1, 1],
  ])("is not updated in a folder that became a synced one %s", async (_when, riskyFrom, writes, removals) => {
    const { runner, removed, copyRequests } = runnerHarness({ riskyFrom });
    const switched = vi.fn();
    expect(await runner("/synthetic/source.sqlite", switched)).toMatchObject({ ok: false, failure: "target-risky" });
    expect(copyRequests).toHaveLength(writes);
    expect(removed.length).toBeGreaterThanOrEqual(removals);
    expect(switched).not.toHaveBeenCalled();
  });

  it("hands the switch the yes that was judged for the copy", async () => {
    const { runner } = runnerHarness();
    const switched = vi.fn(async () => ({ ok: true as const }));
    await runner("/synthetic/source.sqlite", switched);
    expect(switched).toHaveBeenCalledWith(expect.any(String), IDENTITY, true);
  });
});

function copyHarness(options: {
  running: boolean;
  switchOutcome: { ok: false; code: string };
  restart?: boolean;
  allowed?: boolean;
}) {
  const events: string[] = [];
  let running = options.running ? { port: 1 } : undefined;
  const recorded: string[] = [];
  const approvals: boolean[] = [];
  const copy = createLocalCopy({
    state: { locale: "en", databasePath: () => "/synthetic/db.sqlite", candidates: { get: () => undefined } } as never,
    info: { snapshot: async () => ({}) } as never,
    backend: {
      start: async (kind: string, override?: { allowSchemaMigration: boolean }) => {
        events.push(`start-${kind}`);
        if (override) approvals.push(override.allowSchemaMigration);
        if (kind === "restart") {
          if (options.restart) running = { port: 1 };
          return options.restart ? { ok: true } : { ok: false, code: "CHILD_EXITED" };
        }
        running = undefined;
        return options.switchOutcome;
      },
      presenter: () => ({
        clear: () => events.push("clear"),
        present: ({ code }: { code: string }) => events.push(`present ${code}`),
      }),
    } as never,
    supervisor: {
      get running() {
        return running;
      },
    } as never,
    success: {
      opens: () => 0,
      finish: (outcome: { ok: boolean; code?: string }) => recorded.push(outcome.ok ? "ok" : (outcome.code ?? "")),
    } as never,
    runner: async (_source, switchTo) => {
      const outcome = await switchTo("/synthetic/copy.sqlite", IDENTITY, options.allowed ?? true);
      return outcome.ok || outcome.busy
        ? { ok: true, target: "/synthetic/copy.sqlite" }
        : {
            ok: false,
            reason: "failed",
            failure: "start-failed",
            errorCode: "COPY_START_FAILED",
            backend: { code: outcome.code },
          };
    },
    stopForCopy: async () => true,
    log: () => undefined,
  });
  return { copy, events, recorded, approvals };
}

describe("a switch to the copy that fails", () => {
  it("records and shows the backend's own code, and brings the previous database back when it was serving", async () => {
    const { copy, events, recorded } = copyHarness({
      running: true,
      switchOutcome: { ok: false, code: "SCHEMA_TOO_NEW" },
      restart: true,
    });
    const result = await copy(undefined);
    expect(result).toEqual({ ok: false, reason: "failed", errorCode: "SCHEMA_TOO_NEW", message: expect.any(String) });
    expect(result.ok ? "" : result.message).toContain("The original file was not changed.");
    expect(recorded).toEqual(["SCHEMA_TOO_NEW"]);
    expect(events).toEqual(["start-change-db", "start-restart", "clear"]);
  });

  it.each([true, false])("starts the copy with the judgement it was given: %s", async (allowed) => {
    const { copy, approvals } = copyHarness({ running: false, switchOutcome: { ok: false, code: "X" }, allowed });
    await copy(undefined);
    expect(approvals).toEqual([allowed]);
  });

  it("presents the code when the previous database cannot come back, or nothing was serving", async () => {
    const stuck = copyHarness({ running: true, switchOutcome: { ok: false, code: "SCHEMA_TOO_NEW" } });
    expect(await stuck.copy(undefined)).toMatchObject({ errorCode: "SCHEMA_TOO_NEW" });
    expect(stuck.events).toEqual(["start-change-db", "start-restart", "present SCHEMA_TOO_NEW"]);
    const idle = copyHarness({ running: false, switchOutcome: { ok: false, code: "DB_PERMISSION" } });
    expect(await idle.copy(undefined)).toMatchObject({ errorCode: "DB_PERMISSION" });
    expect(idle.events).toEqual(["start-change-db", "present DB_PERMISSION"]);
  });
});
