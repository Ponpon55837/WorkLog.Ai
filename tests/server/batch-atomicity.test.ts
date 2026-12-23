/*
 * The two batch writes over real HTTP, where no transaction surrounds the call:
 *
 *   a full disk => the fixed answer, and nothing of the batch is stored
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { DATABASE_DISK_FULL_MESSAGE, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-batch-api-")));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(directory, "orchard");
  mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"), {
    backup: { directory: join(directory, "backups") },
  });
  cleanups.push(() => store.close());
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const db = (store as unknown as { db: DatabaseSync }).db;
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const rows = () => ({
    sessions: db.prepare("SELECT * FROM sessions ORDER BY id").all(),
    events: db.prepare("SELECT * FROM work_events ORDER BY id").all(),
    requests: db.prepare("SELECT * FROM metadata_backfill_requests ORDER BY id").all(),
  });
  const fillTheDisk = (spare: number) => {
    const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
    db.exec(`PRAGMA max_page_count = ${pages + spare}`);
  };
  return { root, store, projectId, db, post, rows, fillTheDisk };
}

const full = { status: 507, body: { error: DATABASE_DISK_FULL_MESSAGE, code: "database_disk_full" } };

describe("a batch over HTTP on a full disk", () => {
  it("answers the fixed message to a handoff import and stores nothing", async () => {
    const { root, post, rows, fillTheDisk } = await world();
    const sourcePaths = [1, 2, 3, 4, 5].map((n) => `.openspec/handoffs/h${n}.md`);
    sourcePaths.forEach((path, index) => {
      const lines = Array.from({ length: 1_500 }, (_, line) => `pruned cache line ${index} of ${line} rows.`);
      writeFileSync(
        join(root, path),
        `# H${index}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\n${lines.join("\n")}\n`,
      );
    });
    const before = rows();
    fillTheDisk(30);

    expect(await post("/api/imports/handoffs", { projectRoot: root, sourcePaths })).toMatchObject(full);
    expect(rows()).toEqual(before);
  });

  it("answers the fixed message to a backfill and stores nothing", async () => {
    const { root, store, projectId, db, post, rows, fillTheDisk } = await world();
    const ids = [1, 2, 3, 4, 5].map((n) => {
      const made = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `gap-${n}`,
        title: `Gap ${n}`,
        summary: "Synthetic work.",
        verification: { status: "passed" },
      });
      if (made.outcome !== "finalized") throw new Error(made.reason);
      db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(made.session.id);
      return made.session.id;
    });
    const created = store.createMetadataBackfillRequest({ projectId });
    if (created.outcome !== "metadata_backfill_request") throw new Error(created.outcome);
    const before = rows();
    fillTheDisk(10);

    const answer = await post("/api/backfill/metadata", {
      requestId: created.request.id,
      updates: ids.map((sessionId, index) => ({
        sessionId,
        changedFiles: Array.from({ length: 60 }, (_, file) => `src/area-${index}/module-${file}-${"x".repeat(80)}.ts`),
        verification: { status: "passed" },
      })),
    });

    expect(answer).toMatchObject(full);
    expect(rows()).toEqual(before);
  });
});
