import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_LEASE_MAX_AGE_MS,
  REPAIR_CHANNELS,
  RESTORE_FAILURE_REASONS,
  busyDetailOf,
  copyStatusOfRestore,
  countActiveAgentLeases,
  repairInputSchemas,
  restoreFailureOf,
  restoreMessages,
  runFailureText,
  viewOf,
  type DatabaseRestoreOutcome,
} from "../../packages/desktop-core/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function checked(status: string): DatabaseRestoreOutcome {
  return { outcome: "checked", result: { type: "restore-result", status } } as unknown as DatabaseRestoreOutcome;
}

describe("restore failure classification", () => {
  it.each([
    ["ok", null],
    ["in-use", "agents-running"],
    ["locked", "locked"],
    ["no-space", "no-space"],
    ["newer-schema", "newer-schema"],
    ["not-database", "not-database"],
    ["corrupt", "corrupt"],
    ["verify-failed", "verify-failed"],
    ["missing", "missing"],
    ["same-file", "same-file"],
    ["upgrade-not-allowed", "migration-blocked-by-storage"],
    ["preview-changed", "preview-changed"],
    ["failed", "failed"],
  ])("maps the child's %s to %s", (status, reason) => {
    expect(restoreFailureOf(checked(status))).toBe(reason);
  });

  // The way out reports as a copy does (#666): one row per status, so a new one is decided and not guessed.
  it.each([
    ["ok", "ok"],
    ["in-use", "target-exists"],
    ["locked", "failed"],
    ["no-space", "no-space"],
    ["newer-schema", "failed"],
    ["not-database", "failed"],
    ["corrupt", "failed"],
    ["verify-failed", "integrity-failed"],
    ["missing", "failed"],
    ["same-file", "failed"],
    ["upgrade-not-allowed", "failed"],
    ["preview-changed", "failed"],
    ["failed", "failed"],
  ])("a restore into a new file that ends %s is a copy that ends %s", (status, copy) => {
    expect(copyStatusOfRestore(checked(status))).toBe(copy);
  });

  it.each([
    ["DATABASE_DISK_FULL", "no-space"],
    ["DATABASE_NEEDS_RECOVERY", "needs-recovery"],
    ["DATABASE_MIGRATION_FAILED", "failed"],
  ])("a restore into a new file that storage stopped with %s is %s", (code, copy) => {
    const stopped = { outcome: "checked", result: { type: "restore-result", status: "stopped", code } };
    expect(copyStatusOfRestore(stopped as unknown as DatabaseRestoreOutcome)).toBe(copy);
    expect(copyStatusOfRestore({ outcome: "unknown" } as unknown as DatabaseRestoreOutcome)).toBe("failed");
  });

  it("treats a child that could not answer as failed", () => {
    expect(restoreFailureOf({ outcome: "failed" } as unknown as DatabaseRestoreOutcome)).toBe("failed");
  });

  it("does not call a request that got no verdict a plain failure, and the text claims nothing about the data", () => {
    const unknown = { outcome: "unknown", code: "CHILD_EXITED", detail: "x" } as unknown as DatabaseRestoreOutcome;
    expect(restoreFailureOf(unknown)).toBe("outcome-unknown");
    for (const locale of ["en", "zh-TW"] as const) {
      const messages = restoreMessages(locale);
      const text = runFailureText(messages, {
        ok: false,
        reason: "outcome-unknown",
        dataIntact: false,
        backendRunning: true,
      });
      expect(text).toBe(messages.outcomeUnknown);
      expect(text).not.toContain(messages.dataIntact);
    }
  });

  it("names what holds a restore back", () => {
    expect(busyDetailOf({ current: { kind: "restore" }, pageAction: false, activity: null })).toEqual({
      source: "operation",
      operation: "restore",
    });
    expect(busyDetailOf({ current: null, pageAction: true, activity: null })).toEqual({ source: "page-action" });
    expect(busyDetailOf({ current: null, pageAction: false, activity: { status: "unknown" } })).toEqual({
      source: "unknown",
    });
    expect(
      busyDetailOf({
        current: null,
        pageAction: false,
        activity: { status: "known", busy: ["import"], pendingImport: false },
      }),
    ).toEqual({ source: "activity", activities: ["import"] });
    expect(
      busyDetailOf({
        current: null,
        pageAction: false,
        activity: { status: "known", busy: [], pendingImport: false },
      }),
    ).toBeNull();
  });

  it("marks a file that cannot be restored from with its problem", () => {
    const base = { path: "/p/a.sqlite", fileName: "a.sqlite", bytes: 10, needsMigration: false };
    expect(viewOf({ ...base, status: "ok", schemaVersion: 3, projects: 1, sessions: 2 }).problem).toBeNull();
    expect(viewOf({ ...base, status: "newer-schema" }).problem).toBe("newer-schema");
    expect(viewOf({ ...base, status: "corrupt" }).problem).toBe("corrupt");
  });
});

describe("restore messages", () => {
  it("covers every failure reason in both languages without command wording", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = restoreMessages(locale);
      for (const reason of RESTORE_FAILURE_REASONS) {
        const text = runFailureText(messages, { ok: false, reason, dataIntact: true, backendRunning: true });
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toMatch(/pnpm|npm|terminal|終端|命令列|指令/i);
      }
    }
  });

  it("says a changed database or backup left the data alone, in both languages", () => {
    const changed = { ok: false, reason: "preview-changed", dataIntact: true, backendRunning: true } as const;
    expect(runFailureText(restoreMessages("zh-TW"), changed)).toBe(
      "比較之後，目前的資料或備份檔有變動，所以沒有還原。請重新選擇備份並確認。 原本的資料庫沒有任何變更。",
    );
    expect(runFailureText(restoreMessages("en"), changed)).toBe(
      "Your data or the backup file changed after the comparison, so nothing was restored. Choose the backup again and confirm. The original database was not changed.",
    );
  });

  it("asks to close the Agents first, and says the data was not changed", () => {
    expect(restoreMessages("zh-TW").agentsRunning).toContain("請先關閉 Claude Code / Codex 等 Agent 再還原");
    expect(restoreMessages("en").agentsRunning).toMatch(/Close Claude Code, Codex and other Agents/);
    const locked = runFailureText(restoreMessages("en"), {
      ok: false,
      reason: "locked",
      dataIntact: true,
      backendRunning: true,
    });
    expect(locked).toMatch(/unchanged|not changed|intact/i);
  });
});

describe("agent lease counting", () => {
  function lease(root: string, runtime: string, name: string, action: string, ageMs: number): void {
    const directory = join(root, "leases", runtime);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, name);
    writeFileSync(file, JSON.stringify({ action, createdAt: "2026-01-01T00:00:00.000Z" }));
    const time = new Date(Date.now() - ageMs);
    utimesSync(file, time, time);
  }

  it("counts only fresh mcp leases", async () => {
    const root = makeTemporaryDirectory("wi-agent-leases-");
    roots.push(root);
    lease(root, "rt1", "a.lease", "mcp", 1_000);
    lease(root, "rt1", "b.lease", "serve", 1_000);
    lease(root, "rt2", "c.lease", "mcp", AGENT_LEASE_MAX_AGE_MS + 60_000);
    expect(await countActiveAgentLeases(root)).toBe(1);
  });

  it("counts none for a missing folder", async () => {
    expect(await countActiveAgentLeases(join(tmpdir(), "wi-no-such-root-xyz"))).toBe(0);
  });
});

describe("restore IPC contract", () => {
  it("accepts no path from the page", () => {
    expect(repairInputSchemas.restoreList.safeParse({}).success).toBe(true);
    expect(repairInputSchemas.restoreList.safeParse({ path: "/etc/x" }).success).toBe(false);
    expect(repairInputSchemas.restorePick.safeParse({ path: "/etc/x" }).success).toBe(false);
    expect(repairInputSchemas.restoreRun.safeParse({ backupId: "/etc/passwd" }).success).toBe(false);
    expect(repairInputSchemas.restoreRun.safeParse({ backupId: crypto.randomUUID(), path: "/x" }).success).toBe(false);
    expect(repairInputSchemas.restoreRun.safeParse({ backupId: crypto.randomUUID() }).success).toBe(true);
  });

  it("registers the channels", () => {
    expect(REPAIR_CHANNELS.restoreRun).toBe("restore:run");
  });
});
