/*
 * A handoff imports through the same finalize request its preview compares:
 *
 *   changed_since_import <=> the record holds a print and the print of the file's request differs from it
 *
 * The file's modified time and the folder the request names are not what the file says.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { git } from "../helpers/monorepo.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PATH = ".openspec/handoffs/done.md";
const MODIFIED = new Date("2026-03-04T05:06:07.000Z");

function write(root: string, summary: string) {
  const file = join(root, PATH);
  mkdirSync(dirname(file), { recursive: true });
  // No recorded date; a changed file written under the project's own folder name.
  writeFileSync(
    file,
    `# Fictional harbor work\n\nStatus: completed\n\n## Summary\n\n${summary}\n\nchangedFiles: ["orchard/src/a.ts"]\n`,
  );
  utimesSync(file, MODIFIED, MODIFIED);
  return file;
}

type Item = { decision: string; reason?: string; existingSessionId?: string; changedFiles: string[] };
type Imported = {
  imported: number;
  sessionIds?: string[];
  existingSessionIds?: string[];
  skipped?: Record<string, number[]>;
  failures?: Record<string, number[]>;
};

async function world() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-handoff-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, "orchard");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  const worktree = join(base, "picker");
  git(root, "worktree", "add", "-q", "-b", "picker", worktree);
  const store = new WorkIntelligenceStore(join(base, "work.sqlite"), { backup: { directory: join(base, "backups") } });
  cleanups.push(() => store.close());
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  await store.setProjectFollowWorktrees(projectId, true);
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "handoff-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  const call = async <T>(dispatcher: string, operation: string, args: Record<string, unknown>): Promise<T> => {
    const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    if (!content!.text.startsWith("{")) throw new Error(content!.text);
    return JSON.parse(content!.text) as T;
  };
  const preview = async (projectRoot: string) =>
    (await call<{ items: Item[] }>("work_read", "work_preview_handoff_import", { projectRoot })).items[0]!;
  const importFrom = (projectRoot: string) =>
    call<Imported>("work_write_idempotent", "work_import_handoffs", { projectRoot, sourcePaths: [PATH] });
  const dataRevision = () =>
    Number(
      (
        (store as unknown as { db: DatabaseSync }).db
          .prepare("SELECT data_revision AS r FROM change_revisions")
          .get() as { r: number }
      ).r,
    );
  return { root, worktree, store, preview, importFrom, dataRevision };
}

async function imported() {
  const w = await world();
  const file = write(w.root, "The fictional harbor work is done.");
  const made = await w.importFrom(w.root);
  expect(made.failures).toBeUndefined();
  return { ...w, file, id: made.sessionIds![0]! };
}

describe("a handoff that records no date", () => {
  it("takes the file's modified time, and no commit observed now", async () => {
    const { store, id } = await imported();

    const record = store.getSessionById(id)!;
    expect(record.completedAt).toBe(MODIFIED.toISOString());
    expect([record.commitSha, record.gitBranch]).toEqual([undefined, undefined]);
    expect(record.changedFiles).toEqual(["src/a.ts"]);
  });

  it("is already imported when only its modified time moves", async () => {
    const { root, file, id, preview } = await imported();
    const later = new Date("2026-04-05T00:00:00.000Z");
    utimesSync(file, later, later);

    expect(await preview(root)).toMatchObject({
      decision: "already_imported",
      reason: "already_imported",
      existingSessionId: id,
    });
  });

  it("is already imported from a worktree under another folder name", async () => {
    const { worktree, preview } = await imported();
    write(worktree, "The fictional harbor work is done.");

    const item = await preview(worktree);

    expect(item.reason).toBe("already_imported");
    expect(item.changedFiles).toEqual(["src/a.ts"]);
  });

  it("says the content changed since the import, and writes nothing", async () => {
    const { worktree, id, preview, importFrom, dataRevision } = await imported();
    write(worktree, "Other fictional work at the same path.");

    expect(await preview(worktree)).toMatchObject({
      decision: "already_imported",
      reason: "changed_since_import",
      existingSessionId: id,
    });
    const before = dataRevision();
    const again = await importFrom(worktree);
    expect(again).toMatchObject({ imported: 0, skipped: { changed_since_import: [0] }, existingSessionIds: [id] });
    expect(again.failures).toBeUndefined();
    expect(dataRevision()).toBe(before);
  });

  it("claims no change for a record written before prints", async () => {
    const { root, store, preview } = await imported();
    (store as unknown as { db: DatabaseSync }).db.exec("UPDATE sessions SET request_fingerprint = NULL");
    write(root, "Other fictional work at the same path.");

    expect((await preview(root)).reason).toBe("already_imported");
  });
});
