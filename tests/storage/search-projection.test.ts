import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { resetProjection, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { SEARCH_INDEXED_COLUMNS } from "../../packages/storage/src/search-documents.js";
import { tokenize } from "../../packages/storage/src/search-text.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { indexSearch, rebuildSearch } from "../helpers/build-projections.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { ftsState, ftsTruth, searchTruth } from "../helpers/search-truth.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { COLLIDING_PATHS, searchPathRows } from "../helpers/search-path-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * The search projection (#659): at rest its two tables, its skips and the full-text table equal what a plain reading of
 * the facts gives, and no answer is told as complete that the facts would not give.
 */

const REPOSITORY = resolve(import.meta.dirname, "../..");
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
const connections: DatabaseSync[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) db.close();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = makeTemporaryDirectory("wi-search-projection-");
  directories.push(directory);
  const path = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
  stores.push(store);
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const added = store.addProject(name, root);
    store.updateProject(added.id, { status: "tracked" });
    return { id: added.id, root, name };
  };
  return { store, db: store.databaseHandle, path, directory, project };
}

let serial = 0;
function finalize(store: WorkIntelligenceStore, root: string, extra: Record<string, unknown> = {}) {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `s${(serial += 1)}`,
    title: "Alpha comb",
    summary: "Synthetic summary.",
    ...extra,
  } as never);
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

function record(store: WorkIntelligenceStore, root: string, extra: Record<string, unknown> = {}) {
  const result = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: `k${(serial += 1)}`,
      kind: "decision",
      title: "Alpha decision",
      body: "Synthetic body.",
      ...extra,
    } as never,
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

const rows = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

function check(db: DatabaseSync): void {
  const wanted = searchTruth(db);
  expect(indexedChunks(db)).toEqual(wanted.chunks);
  const key = (row: { doc_type: string; doc_id: string; path: string }) =>
    JSON.stringify([row.doc_type, row.doc_id, row.path]);
  expect(searchPathRows(db).sort((a, b) => (key(a) < key(b) ? -1 : 1))).toEqual(wanted.paths);
  expect(
    rows(
      db,
      "SELECT entity_type, entity_id, reason, project_id FROM projection_skips WHERE name = 'search' ORDER BY 1, 2",
    ),
  ).toEqual(wanted.skips);
  expect(ftsState(db, "search_fts")).toEqual(ftsTruth(wanted.chunks));
}

const WORDS = [
  "alpha",
  "searchIndex",
  "HTTPServer",
  "C++",
  "c#",
  "查詢索引",
  "エラー",
  "的",
  "v1.7.36",
  "x\u0000y",
  "éclair",
];
const FILES = [
  "a.ts",
  "A.ts",
  "src/a.ts",
  "SRC/a.ts",
  "src\\b.ts",
  "./src/c.ts",
  "a.ts:12",
  "b.ts#L7",
  "docs/蜂.md",
  "x/\ud800.ts",
  "x/\ud801.ts",
  ...COLLIDING_PATHS,
];

function generator(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
}

/** Random writes of the product's writers, with slices between them; the index is compared with the facts at intervals. */
function history(seed: number, steps: number): void {
  const { store, db, project } = fixture();
  const next = generator(seed);
  const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
  const text = (count: number) => Array.from({ length: 1 + next(count) }, () => pick(WORDS)).join(" ");
  const some = <T>(count: number, make: () => T) => Array.from({ length: next(count + 1) }, make);
  const projects = [project("p0"), project("p1")];
  const ids = (table: string, where = "1") =>
    (db.prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY walk_seq`).all() as Array<{ id: string }>).map(
      (row) => row.id,
    );
  const files = () => [
    ...some(3, () => pick(FILES)),
    ...(next(8) === 0 ? Array.from({ length: 21 }, (_, i) => `w/${i}.ts`) : []),
  ];
  indexSearch(db);
  for (let step = 0; step < steps; step += 1) {
    const home = pick(projects);
    const sessions = ids("sessions");
    const kind = next(14);
    if (kind < 3 || sessions.length === 0) {
      finalize(store, home.root, {
        title: text(3),
        summary: text(5),
        changedFiles: files(),
        events: some(2, () => ({ type: "execution", summary: text(3) })),
        ...(next(2) ? { handoffContent: `# ${text(2)}\n${text(4)}\n## ${text(1)}\n${text(3)}` } : {}),
        workSummary: { outcomes: some(2, () => text(2)), scope: [], decisions: [], verification: [], nextSteps: [] },
        ...(next(2) ? { verification: { status: "passed", gaps: some(3, () => text(2)) } } : {}),
      });
    } else if (kind === 3) {
      record(store, home.root, {
        title: text(3),
        body: text(6),
        tags: some(2, () => pick(WORDS)),
        references: some(3, () => pick(FILES)),
      });
    } else if (kind === 4) {
      store.setSessionVoid({ sessionId: pick(sessions), voided: next(3) !== 0, reason: "synthetic" });
    } else if (kind === 5) {
      store.updateSessionTitle({ sessionId: pick(sessions), title: text(3) });
    } else if (kind === 6) {
      store.updateSessionMetadata({
        sessionId: pick(sessions),
        changedFiles: files(),
        changedFilesMode: "replace",
      } as never);
    } else if (kind === 7) {
      store.updateProject(home.id, { name: (home.name = pick(["src", "docs", `n${step}`])) });
    } else if (kind === 8) {
      const voided = ids("sessions", "voided_at IS NOT NULL");
      if (voided.length > 0) store.deleteSession(pick(voided));
    } else if (kind === 9 && next(5) === 0 && projects.length > 1) {
      const gone = projects.splice(next(projects.length), 1)[0]!;
      store.deleteProject(gone.id, db.prepare("SELECT name FROM projects WHERE id = ?").get(gone.id)!.name as string);
    } else if (kind === 12) {
      store.updateSessionVerification(pick(sessions), { status: "passed", gaps: some(3, () => text(2)) }, "web");
    } else if (kind === 13) {
      db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(
        pick([
          '{"gaps":"alpha"}',
          '{"gaps":[1,"c#",null]}',
          '{"gaps":[]}',
          '{"gaps":["x\\u0000y \\ud800"]}',
          '["alpha"]',
          "not json",
          null,
        ]),
        pick(sessions),
      );
    } else if (kind === 10) {
      db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(
        pick(['{"a":1}', "not json", '["x"]']),
        pick(sessions),
      );
    } else {
      db.prepare("UPDATE work_events SET summary = ? WHERE session_id = ?").run(text(3), pick(sessions));
    }
    for (let slices = next(3); slices > 0; slices -= 1) {
      runProjectionSlice(db, SEARCH, next(3) ? "changes" : "walk", { maxEntities: 1 + next(5) });
    }
    if (step % 25 === 24) {
      indexSearch(db);
      check(db);
    }
  }
  indexSearch(db);
  check(db);
  rebuildSearch(db);
  check(db);
}

describe("the search projection", () => {
  it.each([7, 8, 9])("equals a plain reading of the facts through random history %i", (seed) => history(seed, 150));

  it("keeps the first 4,096 chunks of a longer document, says it is oversized and still finds its title", () => {
    const { store, db, project } = fixture();
    const home = project("big");
    const handoff = (count: number) => Array.from({ length: count }, (_, i) => `## h${i}\nword${i}`).join("\n");
    // Title, summary and event are three chunks: 4,093 sections fill the document exactly, one more cuts one.
    finalize(store, home.root, { title: "Exact fit", handoffContent: handoff(4_093) });
    finalize(store, home.root, { title: "Overflowing", handoffContent: handoff(4_094) });
    indexSearch(db);
    check(db);
    expect(rows(db, "SELECT reason FROM projection_skips WHERE name = 'search'")).toEqual([{ reason: "oversized" }]);
    expect(indexedChunks(db)).toHaveLength(8_192);
    const found = store.recall({ q: "Overflowing", limit: 5 });
    expect(found.outcome === "recall" && found.hits.map((hit) => hit.title)).toContain("Overflowing");
    expect(found.outcome === "recall" && found.completeness).toMatchObject({ state: "pending", reason: "skipped" });
  });

  it("tells a search of every project of the skips of the tracked ones only, and lists no projects for it", () => {
    const { store, db, project } = fixture();
    const home = project("home");
    finalize(store, home.root);
    indexSearch(db);
    const skip = db.prepare(
      "INSERT INTO projection_skips (name, entity_type, entity_id, reason, project_id) VALUES ('search', 'session', 'x', 'oversized', ?)",
    );
    const state = () => {
      const found = store.recall({ q: "Alpha", limit: 5 });
      return found.outcome === "recall" ? (found.completeness?.state ?? "complete") : found.outcome;
    };
    const states = [null, home.id, "gone"].map((projectId) => {
      db.exec("DELETE FROM projection_skips");
      skip.run(projectId);
      return state();
    });
    expect(states).toEqual(["pending", "pending", "complete"]);
    db.exec(`UPDATE projection_skips SET project_id = '${home.id}'`);
    db.exec(`UPDATE projects SET status = 'paused' WHERE id = '${home.id}'`);
    expect(state()).toBe("complete");

    const work = () => {
      const { totals } = withReadProbe(db, () => store.recall({ q: "zzqxnomatchterm", limit: 5 }));
      return { executions: totals.executions, rows: totals.rows };
    };
    db.exec("DELETE FROM projection_skips");
    const few = work();
    for (let index = 0; index < 30; index += 1) project(`more-${index}`);
    indexSearch(db);
    expect(work()).toEqual(few);
  });

  it("ranks a file given by its place on disk as the same file given by its path in the project", () => {
    const { store, db, project } = fixture();
    project("other");
    const home = project("home");
    const file = "src/alpha.ts";
    finalize(store, home.root, { changedFiles: [file] });
    indexSearch(db);
    const found = (path: string) => {
      const answer = store.recall({ paths: [path] });
      return answer.outcome === "recall" && answer.hits;
    };
    expect(found(file)).toMatchObject([{ projectId: home.id }]);
    expect(found(join(home.root, file))).toEqual(found(file));
  });

  it("takes no chunk of a document whose walk_seq does not fit its ids", () => {
    const { store, db, project } = fixture();
    const id = finalize(store, project("late").root);
    db.exec("DROP TRIGGER trg_stamp_sessions_alone");
    db.prepare("UPDATE sessions SET walk_seq = ? WHERE id = ?").run(2 ** 41, id);
    indexSearch(db);
    expect(rows(db, "SELECT reason FROM projection_skips WHERE name = 'search'")).toEqual([{ reason: "oversized" }]);
    expect(rows(db, "SELECT 1 FROM search_documents")).toEqual([]);
  });

  it("reads, then writes, after the full-text table was emptied with rows in it", () => {
    const { store, db, project } = fixture();
    const id = finalize(store, project("reset").root);
    indexSearch(db);
    runImmediateTransaction(db, () => resetProjection(db, SEARCH));
    indexSearch(db);
    expect(() => store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" })).not.toThrow();
    indexSearch(db);
    check(db);
  });

  it("leaves no word of a permanently deleted or redacted record in its tables or the full-text table", () => {
    const { store, db, path, directory, project } = fixture();
    const home = project("secret");
    const id = finalize(store, home.root, {
      title: "zzzmarker",
      changedFiles: ["src/zzzmarker.ts"],
      handoffContent: "zzzmarker",
    });
    record(store, home.root, { title: "zzzmarker note", references: ["src/zzzmarker.ts"] });
    indexSearch(db);
    const left = () =>
      JSON.stringify([
        indexedChunks(db).map((chunk) => chunk.content),
        rows(db, "SELECT path FROM search_paths"),
        ftsState(db, "search_fts").tokens,
      ]);
    expect(left()).toContain("zzzmarker");
    store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
    store.deleteSession(id);
    store.deleteProject(home.id, home.name);
    db.exec("INSERT INTO search_fts (search_fts) VALUES ('optimize')");
    expect(left()).not.toContain("zzzmarker");
    // A redaction forgets all the index at once; the next build reads the masked text.
    const other = project("keys");
    finalize(store, other.root, { title: `zzzmarker ghp_${"D".repeat(36)}`, changedFiles: ["src/keys.ts"] });
    indexSearch(db);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    redactDatabase({ databasePath: path, apply: true, backup: { directory: join(directory, "backups") } });
    const after = new DatabaseSync(path);
    connections.push(after);
    expect(
      rows(
        after,
        "SELECT 1 FROM search_documents UNION ALL SELECT 1 FROM search_paths UNION ALL SELECT 1 FROM search_path_refs",
      ),
    ).toEqual([]);
    expect(ftsState(after, "search_fts").tokens).toEqual([]);
    expect(rows(after, "SELECT 1 FROM projection_state WHERE name = 'search'")).toEqual([]);
  });

  it.each([
    ["has no state row", "DELETE FROM projection_state WHERE name = 'search'"],
    ["is stored lower", "UPDATE projection_state SET version = version - 1 WHERE name = 'search'"],
    ["is stored higher", "UPDATE projection_state SET version = version + 1 WHERE name = 'search'"],
    ["is being built", "INSERT INTO projection_walks (name, entity_type, entity_id) VALUES ('search', '', '')"],
  ])("answers from no stored row while the index %s", (_, sql) => {
    const { store, db, project } = fixture();
    const home = project("gate");
    finalize(store, home.root, { changedFiles: ["src/a.ts"] });
    record(store, home.root, { references: ["src/a.ts"] });
    indexSearch(db);
    db.exec(sql);
    const reads: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (statement: string) => {
      if (/\b(FROM|JOIN)\s+search_(documents|raw_chunks|paths|path_refs|fts)\b/u.test(statement)) reads.push(statement);
      return prepare(statement);
    };
    const newer = sql.includes("version + 1");
    const recall = store.recall({ q: "alpha", paths: ["src/a.ts"] });
    const context = store.getContext(home.root, { task: "alpha", paths: ["src/a.ts"] });
    db.prepare = prepare;
    const pending = { state: "pending", projection: "search", reason: newer ? "newer_version" : "rebuilding" };
    expect(recall).toMatchObject({ hits: [], confidence: "none", completeness: pending });
    expect(context).toMatchObject({ completeness: pending, relevant: { knowledge: [], sessions: [] } });
    expect(context.outcome === "context" && context.relevant).not.toHaveProperty("knowledgeHint");
    expect(reads).toEqual([]);
  });

  it("does not list a record voided after the index was caught up, and says it may miss", () => {
    const { store, db, path, project } = fixture();
    const id = finalize(store, project("behind").root, { title: "Voided later" });
    indexSearch(db);
    // Another process writes and keeps the lock: the read cannot catch up.
    const other = new DatabaseSync(path);
    connections.push(other);
    other.exec("UPDATE sessions SET voided_at = '2026-01-01T00:00:00.000Z' WHERE id = '" + id + "'");
    other.exec("BEGIN IMMEDIATE");
    const started = performance.now();
    const recall = store.recall({ q: "Voided later" });
    expect(performance.now() - started).toBeLessThan(1_000);
    other.exec("ROLLBACK");
    expect(recall).toMatchObject({ hits: [], completeness: { state: "pending", reason: "behind" } });
  });

  it("is complete right after a write", () => {
    const { store, db, project } = fixture();
    const home = project("fresh");
    indexSearch(db);
    finalize(store, home.root, { title: "Just written" });
    const recall = store.recall({ q: "Just written" });
    expect(recall).toMatchObject({ completeness: { state: "complete" } });
    expect(recall.outcome === "recall" && recall.hits).toHaveLength(1);
  });

  it("has no dirty marks or search triggers left for an older build to read or write", () => {
    const { db } = fixture();
    expect(rows(db, "SELECT name FROM sqlite_master WHERE name = 'search_dirty' OR name LIKE 'trg_search_%'")).toEqual(
      [],
    );
    expect(() => db.prepare("SELECT 1 FROM search_dirty LIMIT 1")).toThrow(/no such table/u);
  });

  it("marks every document of a file from before the projection when a redaction empties its index", () => {
    const { store, db, path, directory, project } = fixture();
    const home = project("older");
    const documents = [
      { doc_type: "knowledge", doc_id: record(store, home.root) },
      { doc_type: "session", doc_id: finalize(store, home.root) },
    ];
    undoMigrationsAfter(db, 76);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const older = new DatabaseSync(path);
    older.exec("DELETE FROM search_dirty");
    older.close();
    // Nothing to mask: the index goes all the same.
    redactDatabase({ databasePath: path, apply: true, backup: { directory: join(directory, "backups") } });
    const after = new DatabaseSync(path);
    connections.push(after);
    expect(rows(after, "SELECT doc_type, doc_id FROM search_dirty ORDER BY doc_type")).toEqual(documents);
  });

  it("forgets wrong averages, at the upgrade and at a rebuild (#673)", () => {
    const { store, db, path, directory, project } = fixture();
    const home = project("drift");
    finalize(store, home.root);
    const drift = () => {
      // SQLite lets no one write the table behind a full-text index while the connection is defensive, which
      // migration 90 leaves it, undone or applied.
      db.enableDefensive(false);
      db.prepare("UPDATE search_fts_data SET block = x'8767FFFF00' WHERE id = 1").run();
    };
    drift();
    rebuildSearch(db);
    check(db);
    undoMigrationsAfter(db, 76);
    drift();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const upgraded = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
    stores.push(upgraded);
    indexSearch(upgraded.databaseHandle);
    check(upgraded.databaseHandle);
  });

  it("cuts words and weighs columns as the pinned version does", () => {
    const sample = ["HTTPServer v1.7.36 C++ c#", "查詢索引 カタカナ 的", "ＡＰＩ snake_case SQLITE_BUSY: 2026-01-04"];
    const columns = Object.values(SEARCH_INDEXED_COLUMNS).map((list) =>
      list.map(({ table, column, field, weight }) => [table, column, field, weight]),
    );
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([sample.map(tokenize), columns]))
      .digest("hex");
    // A change here changes what the index holds: raise SEARCH.version with it, and pin both.
    expect([SEARCH.version, fingerprint.slice(0, 16)]).toEqual([4, "a8d865325498d9f5"]);
  });

  it("has its tables written by the projection alone", () => {
    const sources = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? sources(join(directory, entry.name)) : [join(directory, entry.name)],
      );
    const written =
      /\b(INSERT(\s+OR\s+\w+)?\s+INTO|UPDATE(\s+OR\s+\w+)?|DELETE\s+FROM)\s+search_(documents|raw_chunks|paths|path_refs|fts)\b/u;
    const writers = ["apps", "packages"]
      .flatMap((root) => readdirSync(join(REPOSITORY, root)).map((name) => join(REPOSITORY, root, name, "src")))
      .filter((directory) => existsSync(directory))
      .flatMap(sources)
      .filter((file) => written.test(readFileSync(file, "utf8")))
      .map((file) => file.replaceAll("\\", "/").split("/src/")[1]);
    // Migration 77 empties `search_fts` in place; it is the one other write, and only that statement.
    expect(writers.sort()).toEqual(["projector/search-paths.ts", "projector/search.ts", "schema-migrations.ts"]);
    // The full-text module names the table by parameter: it empties one whole, merges its segments or sets when
    // they merge by themselves, and adds no row.
    const shared = readFileSync(join(REPOSITORY, "packages/storage/src/sqlite-fts.ts"), "utf8");
    expect(shared.match(/INSERT INTO \$\{table\}\([^)]*\) VALUES \((?:[^()]|\([^)]*\))*\)/gu)).toEqual([
      "INSERT INTO ${table}(${table}) VALUES ('delete-all')",
      "INSERT INTO ${table}(${table}, rank) VALUES ('automerge', CAST(? AS INTEGER))",
      "INSERT INTO ${table}(${table}, rank) VALUES ('merge', ?)",
    ]);
    const migrations = readFileSync(join(REPOSITORY, "packages/storage/src/schema-migrations.ts"), "utf8");
    expect(migrations.match(new RegExp(written.source, "gu"))).toEqual(["INSERT INTO search_fts"]);
    expect(migrations).toContain("INSERT INTO search_fts(search_fts) VALUES ('delete-all');");
  });
});
