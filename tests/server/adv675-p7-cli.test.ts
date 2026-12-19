// adv-675 part 7 (M-2): db:redact --private-blocks asks for a scope, previews by default and prints no text.
import { expect, it } from "vitest";
import { runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";

it("the cleanup needs --private-blocks and a scope, previews unless --apply, and lists Session, field and count", async () => {
  const calls: Array<{ apply: boolean; scope: unknown }> = [];
  const messages = { log: [] as string[], error: [] as string[] };
  const deps: DatabaseCliDependencies = {
    runRedaction: (apply, scope) => {
      calls.push({ apply, scope });
      return {
        mode: apply ? "applied" : "dry_run",
        ...(apply ? { backupFileName: "before-cleanup.sqlite" } : {}),
        affectedSessions: 1,
        redactions: { total: 2, byKind: { private_block: 2 } },
        ...(scope ? { privateBlocks: [{ sessionId: "s-1", field: "sessions.summary", rows: 1, blocks: 2 }] } : {}),
      };
    },
    log: (message) => messages.log.push(message),
    error: (message) => messages.error.push(message),
  };
  // No scope is no authorisation; a scope without the command's own flag is not the plain redaction's.
  expect(await runDatabaseCli(["redact", "--private-blocks"], deps)).toBe(1);
  expect(await runDatabaseCli(["redact", "--private-blocks", "--apply"], deps)).toBe(1);
  expect(await runDatabaseCli(["redact", "--session", "s-1", "--apply"], deps)).toBe(1);
  expect(await runDatabaseCli(["redact", "--all", "--apply"], deps)).toBe(1);
  expect(calls).toEqual([]);

  expect(
    await runDatabaseCli(
      ["redact", "--private-blocks", "--session", "s-1", "--field", "sessions.summary", "--field", "sessions.title"],
      deps,
    ),
  ).toBe(0);
  expect(calls).toEqual([
    { apply: false, scope: { sessionId: "s-1", fields: ["sessions.summary", "sessions.title"] } },
  ]);
  expect(messages.log.join("\n")).toContain("s-1 sessions.summary：2 個區塊");
  expect(messages.log.join("\n")).toContain("加上 --apply 才會遮蔽");

  expect(
    await runDatabaseCli(["redact", "--private-blocks", "--project", "p-1", "--before", "2031-01-01", "--apply"], deps),
  ).toBe(0);
  expect(calls[1]).toEqual({ apply: true, scope: { projectId: "p-1", completedBefore: "2031-01-01" } });
  expect(messages.log.join("\n")).toContain("無法復原");
  expect(messages.log.join("\n")).toContain("before-cleanup.sqlite");

  // The plain redaction is as it was: no scope reaches it.
  expect(await runDatabaseCli(["redact", "--apply"], deps)).toBe(0);
  expect(calls[2]).toEqual({ apply: true, scope: undefined });
});
