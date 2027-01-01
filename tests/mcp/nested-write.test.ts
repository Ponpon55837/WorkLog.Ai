/*
 * The two loops that catch the error of one item and go on, inside the transaction every MCP write runs in:
 *
 *   the write of one item throws => nothing of that item stays
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { git } from "../helpers/monorepo.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const NAMES = ["First", "Second", "Third"];
const PATHS = NAMES.map((name) => `.openspec/handoffs/${name.toLowerCase()}.md`);
const REFUSED = "synthetic refusal";

async function world() {
  const base = makeTemporaryDirectory("work-intelligence-nested-write-");
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, "orchard");
  mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
  const store = new WorkIntelligenceStore(join(base, "work.sqlite"), { backup: { directory: join(base, "backups") } });
  cleanups.push(() => store.close());
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "nested-write-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  const call = async <T>(dispatcher: string, operation: string, args: Record<string, unknown>): Promise<T> => {
    const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    if (result.isError || !content!.text.startsWith("{")) throw new Error(content!.text);
    return JSON.parse(content!.text) as T;
  };
  const db = (store as unknown as { db: DatabaseSync }).db;
  const all = (sql: string, ...values: string[]) =>
    db
      .prepare(sql)
      .all(...values)
      .map((row) => ({ ...row }));
  return { root, store, projectId, call, db, all };
}

type Imported = {
  imported: number;
  sessionIds?: string[];
  skipped?: Record<string, number[]>;
  failures?: Record<string, number[]>;
};

/** Three handoffs, and a trigger that refuses the events of the second. */
async function handoffs(action: "ABORT" | "ROLLBACK") {
  const w = await world();
  NAMES.forEach((name, index) =>
    writeFileSync(
      join(w.root, PATHS[index]!),
      `# ${name}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\nPruned the synthetic cache.\n`,
    ),
  );
  w.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON work_events
    WHEN (SELECT title FROM sessions WHERE id = NEW.session_id) = 'Second'
    BEGIN SELECT RAISE(${action}, '${REFUSED}'); END`);
  const run = () =>
    w.call<Imported>("work_write_idempotent", "work_import_handoffs", { projectRoot: w.root, sourcePaths: PATHS });
  /** Every Session with the number of its events. */
  const sessions = () =>
    w.all(
      "SELECT s.title, COUNT(e.id) AS events FROM sessions s LEFT JOIN work_events e ON e.session_id = s.id GROUP BY s.id ORDER BY s.title",
    );
  return { ...w, run, sessions };
}

describe("a handoff import whose second file fails", () => {
  it("keeps only whole Sessions, and a retry imports the failed file", async () => {
    const { db, root, store, run, sessions } = await handoffs("ABORT");

    const first = await run();
    expect(first.failures).toEqual({ failed: [1] });
    expect(sessions()).toEqual([
      { title: "First", events: 2 },
      { title: "Third", events: 2 },
    ]);
    // The sentence is in the store's result, which REST answers with; asking again writes nothing either.
    expect(store.importHandoffs({ projectRoot: root, sourcePaths: PATHS })).toMatchObject({
      imported: [],
      failures: [{ sourcePath: PATHS[1], reason: "import_failed", detail: REFUSED }],
    });

    db.exec("DROP TRIGGER refuse");
    const retry = await run();
    expect(retry.sessionIds?.map((id) => store.getSessionById(id)!.title)).toEqual(["Second"]);
    expect(retry.skipped).toEqual({ already_imported: [0, 2] });
    expect(retry.failures).toBeUndefined();
    expect(sessions()).toEqual(NAMES.map((title) => ({ title, events: 2 })));
  });

  it("answers with the reason and stores none of the three when the engine rolls the transaction back", async () => {
    const { run, sessions } = await handoffs("ROLLBACK");

    const message = await run().then(
      () => "no error",
      (error: Error) => error.message,
    );
    expect(message).toContain(REFUSED);
    expect(message).not.toContain("no transaction is active");
    expect(sessions()).toEqual([]);
  });
});

describe("a metadata backfill whose second Session fails", () => {
  it("keeps every old value of that Session, and a retry writes it with its history", async () => {
    const { root, store, projectId, call, db, all } = await world();
    git(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "a.txt"), "a\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "first");
    const ids = NAMES.map((title) => {
      const made = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `key-${title}`,
        title,
        summary: "Synthetic work.",
        verification: { status: "in_progress" },
      });
      if (made.outcome !== "finalized") throw new Error(made.reason);
      return made.session.id;
    });
    // A claimed commit and branch with no observed checkout: the backfill's own observation corrects them.
    db.prepare("UPDATE sessions SET commit_sha = ?, git_branch = 'claimed', checkout = NULL WHERE id = ?").run(
      "a".repeat(40),
      ids[1]!,
    );
    const { request } = store.createMetadataBackfillRequest({ projectId }) as { request: { id: string } };
    const second = () => ({
      session: all("SELECT * FROM sessions WHERE id = ?", ids[1]!),
      events: all("SELECT * FROM work_events WHERE session_id = ? ORDER BY id", ids[1]!),
      updates: all("SELECT * FROM session_verification_updates WHERE session_id = ?", ids[1]!),
    });
    const gitEvents = () =>
      all(
        "SELECT details_json FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = 'git'",
        ids[1]!,
      ).map((row) => JSON.parse(row.details_json as string) as { previous: unknown });
    const before = second();
    // The last thing written for that Session: everything else of it is in place when this refuses.
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON work_events
      WHEN NEW.session_id = '${ids[1]}' AND json_extract(NEW.details_json, '$.field') = 'git'
      BEGIN SELECT RAISE(ABORT, '${REFUSED}'); END`);
    const update = (sessionId: string) => ({
      sessionId,
      changedFiles: ["src/orchard.ts"],
      verification: { status: "passed" as const, summary: "Synthetic check passed." },
      completedAt: "2026-03-04T05:06:07.000Z",
    });
    const run = () =>
      call<{ updated: number; failures?: Record<string, number[]> }>(
        "work_write_overwrite",
        "work_apply_metadata_backfill",
        { requestId: request.id, updates: ids.map(update) },
      );

    const first = await run();
    expect(first.failures).toEqual({ failed: [1] });
    expect(first.updated).toBe(2);
    expect([ids[0]!, ids[2]!].map((id) => store.getSessionById(id)!.completedAt)).toEqual([
      "2026-03-04T05:06:07.000Z",
      "2026-03-04T05:06:07.000Z",
    ]);
    // The sentence is in the store's result, which REST answers with; asking again writes nothing either.
    const stored = store.applyMetadataBackfill({ updates: [{ ...update(ids[1]!), changedFilesMode: "replace" }] });
    expect(stored).toMatchObject({ updated: [], failures: [{ sessionId: ids[1], code: "failed", reason: REFUSED }] });
    // Files, verification, completion time, commit, branch and receipt_revision are all columns of this row.
    expect(second()).toEqual(before);
    expect(gitEvents()).toEqual([]);

    db.exec("DROP TRIGGER refuse");
    const retry = await run();
    expect(retry.failures).toBeUndefined();
    const written = store.getSessionById(ids[1]!)!;
    expect(written).toMatchObject({
      changedFiles: ["src/orchard.ts"],
      verification: { status: "passed" },
      completedAt: "2026-03-04T05:06:07.000Z",
    });
    // The claimed commit and branch are taken back, and the event keeps them.
    expect([written.commitSha, written.gitBranch]).toEqual([undefined, undefined]);
    expect(second().updates).toHaveLength(1);
    expect(gitEvents()).toMatchObject([{ previous: { commitSha: "a".repeat(40), branch: "claimed" } }]);
  });
});
