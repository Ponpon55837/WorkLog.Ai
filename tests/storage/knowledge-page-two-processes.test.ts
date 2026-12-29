// The state of the Knowledge pages with another process of the operating system on the same file (#659): nothing that
// process writes is lost to the state, and a reader is never given the numbers of a moment that did not exist.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { endChildren } from "../helpers/end-children.js";
import { pagesWorld, type PagesWorld } from "../helpers/knowledge-page-standings.js";
import { pagesHeld, pagesTruth } from "../helpers/knowledge-page-truth.js";
import { closeStore, openStore, settle } from "../helpers/session-paths-world.js";
import { everyProject } from "../helpers/every-project.js";

const ROOT = resolve(import.meta.dirname, "../..");
const WORKER = join(ROOT, "tests/helpers/knowledge-page-worker.ts");
const loader = pathToFileURL(createRequire(join(ROOT, "apps/server/package.json")).resolve("tsx/esm")).href;

const children: ChildProcess[] = [];
let world: PagesWorld;
beforeEach(() => void (world = pagesWorld(openStore())));
afterEach(async () => {
  await endChildren(children);
  closeStore(world);
});

/** The other process, ready to work: `turn` lets it do its next part, and `ended` is that part done. */
interface Other {
  turn(): void;
  ended(): Promise<void>;
}

async function start(mode: "write" | "request" | "import", ...args: string[]): Promise<Other> {
  const child = spawn(
    process.execPath,
    ["--import", loader, WORKER, mode, join(world.directory, "w.sqlite"), ...args],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  children.push(child);
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  const ended = async () => {
    if ((await lines.next()).done) throw new Error("The other process ended.");
  };
  await ended();
  return { turn: () => void child.stdin!.write("go\n"), ended };
}

const count = (sql: string, db = world.db) => (db.prepare(sql).get() as { n: number }).n;

/** Saves the page from a read of its own; `shown` takes the update requests that read showed. */
function saveAgain(key: string, shown: string[] = []): string {
  const page = { projectRoot: world.root, slug: "architecture" };
  const read = world.store.getKnowledgePageContext(page);
  if (read.outcome !== "knowledge_page_context" || !read.reviewToken) throw new Error(read.outcome);
  if ("updateRequests" in read.page) shown.push(...(read.page.updateRequests ?? []).map(({ id }) => id));
  return world.store.saveKnowledgePage({
    ...page,
    idempotencyKey: key,
    sections: [{ heading: "Lamp", content: `The lamp turns ${key}.`, sourceSessionIds: [world.cited] }],
    reviewToken: read.reviewToken,
  }).outcome;
}

describe("the state of the Knowledge pages with two processes", () => {
  it("holds what the records say after one saves a page while the other writes Sessions", async () => {
    const [turns, each] = [4, 30];
    const written = () => count("SELECT COUNT(*) AS n FROM sessions WHERE idempotency_key LIKE 'other-%'");
    const other = await start("write", world.root, String(each));
    let saves = 0;
    const save = () => expect(saveAgain(`save-${(saves += 1)}`)).toBe("knowledge_page_saved");
    const until = Date.now() + 60_000;
    for (let turn = 1; turn <= turns; turn += 1) {
      // Between two turns there is a save for certain; within one, as many as the other process leaves room for.
      expect(written()).toBe((turn - 1) * each);
      save();
      other.turn();
      while (written() < turn * each) {
        save();
        if (Date.now() > until) throw new Error(`The other process wrote ${written()} Sessions.`);
      }
      await other.ended();
    }
    settle(world.db, KNOWLEDGE_PAGE_STATE, 7);
    expect(pagesHeld(world.db)).toEqual(pagesTruth(world.db));
  }, 90_000);

  it("settles exactly the requests its saves had read while the other asks for more", async () => {
    const [turns, each] = [4, 40];
    const table = "knowledge_page_update_requests";
    const asked = () => count(`SELECT COUNT(*) AS n FROM ${table}`);
    // What the world's own set-up asked and answered.
    const [first, before] = [asked(), count(`SELECT COUNT(*) AS n FROM ${table} WHERE answered_by IS NOT NULL`)];
    const other = await start("request", world.root, String(each));
    const shown: string[] = [];
    let saves = 0;
    const save = () => expect(saveAgain(`asked-${(saves += 1)}`, shown)).toBe("knowledge_page_saved");
    const until = Date.now() + 60_000;
    for (let turn = 1; turn <= turns; turn += 1) {
      other.turn();
      while (asked() < first + turn * each) {
        save();
        if (Date.now() > until) throw new Error("The other process asked for too few updates.");
      }
      await other.ended();
    }
    save();
    const answered = world.db.prepare(`SELECT id FROM ${table} WHERE answered_by IS NOT NULL`).all() as {
      id: string;
    }[];
    expect(asked()).toBe(first + turns * each);
    expect(answered.map(({ id }) => id)).toEqual(expect.arrayContaining(shown));
    expect(answered.filter(({ id }) => !shown.includes(id)).length).toBe(before);
    settle(world.db, KNOWLEDGE_PAGE_STATE, 7);
    expect(pagesHeld(world.db)).toEqual(pagesTruth(world.db));
  }, 90_000);

  it("answers with the numbers of one moment, or says it cannot yet, while the other imports", async () => {
    // Another computer's copy of the same project, with Sessions of its own.
    const elsewhere = join(world.directory, "elsewhere");
    mkdirSync(elsewhere);
    world.db.exec(`VACUUM INTO '${join(elsewhere, "w.sqlite")}'`);
    const source = openStore(elsewhere);
    for (let index = 0; index < 60; index += 1) {
      const saved = source.store.finalizeSession({
        projectRoot: world.root,
        idempotencyKey: `elsewhere-${index}`,
        title: `Session elsewhere ${index}`,
        summary: "Fictional summary.",
        completedAt: `2026-03-01T00:00:00.${String(index).padStart(3, "0")}Z`,
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    }
    const bundle = join(world.directory, "bundle.json");
    writeFileSync(bundle, JSON.stringify(source.store.exportProjectData(everyProject(source.store))));
    closeStore(source);

    const before = count("SELECT COUNT(*) AS n FROM sessions");
    const other = await start("import", bundle);
    const seen = { complete: new Set<number>(), pending: 0 };
    // It catches nothing up, so its answer can be asked inside the transaction the truth is read in.
    const reader = new WorkIntelligenceStore(join(world.directory, "w.sqlite"), {
      mode: "read-only",
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
    });
    const read = () => {
      world.store.listKnowledgePagesByCursor({});
      const db = reader.databaseHandle;
      db.exec("BEGIN");
      try {
        const list = reader.listKnowledgePagesByCursor({});
        if (list.outcome !== "knowledge_page_list") throw new Error(list.outcome);
        const truth = pagesTruth(db);
        if (list.totals === undefined) {
          expect(list.completeness).toMatchObject({ state: "pending" });
          expect(list.items.every((item) => item.newSessionCount === undefined)).toBe(true);
          seen.pending += 1;
          return;
        }
        expect(list.totals).toEqual({ pages: truth.pages.length, waiting: truth.waiting.length });
        const of = new Map(truth.pages.map((page) => [page.id, page]));
        for (const item of list.items) {
          const page = of.get(item.id)!;
          expect([item.newSessionCount, item.lateSessionCount]).toEqual([page.after + page.late, page.late]);
        }
        seen.complete.add(count("SELECT COUNT(*) AS n FROM sessions", db));
      } finally {
        db.exec("ROLLBACK");
      }
    };
    // One read before the import, for certain, and the others while it runs.
    read();
    other.turn();
    for (const until = Date.now() + 60_000; count("SELECT COUNT(*) AS n FROM sessions") <= before;) {
      read();
      if (Date.now() > until) throw new Error("The other process imported nothing.");
    }
    // A commit is seen before its write lock is given back, and a slice does not wait for the lock.
    await other.ended();
    settle(world.db, KNOWLEDGE_PAGE_STATE, 7);
    read();
    reader.close();
    expect(seen.complete.size).toBeGreaterThan(1);
    expect(pagesHeld(world.db)).toEqual(pagesTruth(world.db));
  }, 90_000);
});
