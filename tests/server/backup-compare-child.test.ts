import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareBackupForApp, restoreFromBackup } from "../../apps/server/src/backup-restore.js";
import { DesktopChild, type DesktopChildHost } from "../../apps/server/src/desktop-child.js";
import { parseDesktopChildMessage, parseDesktopParentMessage } from "../../packages/schema/src/index.js";
import { dropRevisionTable, issueWorld } from "../helpers/compare-world.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function previewChild() {
  const sent: Record<string, unknown>[] = [];
  const host: DesktopChildHost = {
    pid: 778,
    execPath: "/synthetic/node",
    send: (message, done) => {
      sent.push(message as unknown as Record<string, unknown>);
      done();
    },
    onMessage: () => undefined,
    onDisconnect: () => undefined,
    onSignal: () => undefined,
    exit: () => undefined,
    log: () => undefined,
  };
  const child = new DesktopChild(host, {
    preflight: async () => ({ status: "unreadable" }),
    probePort: async () => ({ free: true }),
    startApi: (() => {
      throw new Error("a preview child never serves");
    }) as never,
    compareBackup: compareBackupForApp,
    restoreFromBackup,
  });
  child.begin();
  /** The reply, read back through the protocol as the parent reads it. */
  const ask = async (message: Record<string, unknown>) => {
    expect(parseDesktopParentMessage(message).ok).toBe(true);
    await child.handle(message);
    const parsed = parseDesktopChildMessage(sent.at(-1));
    expect(parsed.ok).toBe(true);
    return (parsed as { message: Record<string, unknown> }).message;
  };
  return { ask };
}

describe("backup-compare in the preview child", () => {
  it("answers the counts and the keys, and a restore bound to them refuses a later change", async () => {
    const { world, source } = issueWorld(roots);
    const { ask } = previewChild();
    const compared = await ask({ type: "backup-compare", source, databasePath: world.path });
    expect(compared).toMatchObject({ status: "compared", onlyCurrent: 1, onlyBackup: 1, stateChanged: 1 });

    world.add();
    const restored = await ask({
      type: "restore-database",
      source,
      databasePath: world.path,
      upgradeAllowedAt: world.path,
      backupDirectory: join(world.root, "safety"),
      expected: compared.expected,
    });
    expect(restored).toMatchObject({ status: "preview-changed" });
  });

  it("answers no key for a current database that does not count its writes, and restores bound to the backup", async () => {
    const { world, source } = issueWorld(roots);
    dropRevisionTable(world.path);
    const { ask } = previewChild();
    const compared = await ask({ type: "backup-compare", source, databasePath: world.path });
    expect(compared.expected).not.toHaveProperty("current");
    const restored = await ask({
      type: "restore-database",
      source,
      databasePath: world.path,
      upgradeAllowedAt: world.path,
      backupDirectory: join(world.root, "safety"),
      expected: compared.expected,
    });
    expect(restored).toMatchObject({ status: "ok" });
  });

  it("answers failed, with no counts, for a backup it cannot read", async () => {
    const { world } = issueWorld(roots);
    const broken = join(world.root, "broken.bak");
    writeFileSync(broken, "not a database at all, only text".repeat(200));
    const { ask } = previewChild();
    expect(await ask({ type: "backup-compare", source: broken, databasePath: world.path })).toEqual({
      type: "backup-compare-result",
      status: "failed",
    });
  });
});
