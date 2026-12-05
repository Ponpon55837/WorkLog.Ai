import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Completeness, KnowledgePageVersionListResult } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

// The version list and the previous-version seek have one correct plan: the covering list index, which never reads a
// version's row and its sections. Each statistics state a user's file can be in must keep it: none (a new file), a fresh
// ANALYZE (Database maintenance), statistics taken while the table was small (or held one row) and kept as it grew, statistics older than
// the list index (an analyzed 1.7 file upgraded to 1.8), and statistics of different ages on the one table (versions
// red team round 2, N1: the newer index analyzed after the pages grew, the older one not).

interface Layout {
  pages: number;
  versionsOf: (index: number) => number;
  longVersions: number;
}

interface VersionFile {
  path: string;
  options: { backup: { directory: string } };
  pageId: string;
  grow: (db: DatabaseSync, layout: Layout) => void;
}

interface StatisticsState {
  name: string;
  build: (file: VersionFile) => void;
  check: (db: DatabaseSync) => void;
  /** The reads whose SQL without the index in its source reads the rows here: what the pin exists for. */
  unpinnedReadsRows: readonly string[];
}

const PAGE_LIST_INDEX_MIGRATION = 58;
const LIST_INDEX = "idx_knowledge_page_versions_list";
const UNIQUE_INDEX = "idx_knowledge_page_versions_page_version";
const LIST_STATEMENT = /SELECT v\.id, v\.version, v\.walk_seq, v\.title, v\.author, v\.created_at/;
const SEEK_STATEMENT = /v\.version < \?/;
const PIN = `knowledge_page_versions v INDEXED BY ${LIST_INDEX}`;
const SMALL_SECTIONS = JSON.stringify([{ heading: "Window", content: "small", sourceSessionIds: [] }]);
const FULL: Layout = { pages: 300, versionsOf: (index) => 1 + (index % 3), longVersions: 600 };

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function handle(store: WorkIntelligenceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

/** A file whose project holds one page, `architecture`, with one version whose sections hold `content`. */
function versionFile(content: string): VersionFile {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-version-plans-"));
  roots.push(root);
  const path = join(root, "work-intelligence.sqlite");
  const options = { backup: { directory: join(root, "backups") } };
  const store = new WorkIntelligenceStore(path, options);
  const db = handle(store);
  const projectRoot = join(root, "project");
  const project = store.addProject("Plans", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
  store.saveKnowledgePage({
    projectRoot,
    slug: "architecture",
    idempotencyKey: "page-1",
    sections: [{ heading: "Window", content, sourceSessionIds: [] }],
  });
  const page = db.prepare("SELECT * FROM knowledge_pages").get() as Record<string, unknown> & { id: string };
  const version = db.prepare("SELECT * FROM knowledge_page_versions").get() as Record<string, unknown>;
  store.close();
  const pagesAdded = new Set<number>();
  const versionsAdded = new Map<string, number>([[page.id, 1]]);
  return {
    path,
    options,
    pageId: page.id,
    // Adds pages and versions up to `layout`; called again with a larger layout, it adds only what is missing.
    grow(raw, layout) {
      const addPage = copyRows(raw, "knowledge_pages", page);
      const addVersion = copyRows(raw, "knowledge_page_versions", version);
      const upTo = (pageId: string, count: number, small: boolean) => {
        for (let number = (versionsAdded.get(pageId) ?? 0) + 1; number <= count; number += 1)
          addVersion({
            id: `${pageId}-v${number}`,
            page_id: pageId,
            version: number,
            idempotency_key: null,
            ...(small ? { sections_json: SMALL_SECTIONS } : {}),
          });
        versionsAdded.set(pageId, Math.max(versionsAdded.get(pageId) ?? 0, count));
        raw.prepare("UPDATE knowledge_pages SET version = ? WHERE id = ?").run(versionsAdded.get(pageId)!, pageId);
      };
      raw.exec("BEGIN");
      for (let index = 0; index < layout.pages; index += 1) {
        if (!pagesAdded.has(index)) addPage({ id: `page-${index}`, slug: `topic-${index}`, version: 0 });
        pagesAdded.add(index);
        upTo(`page-${index}`, layout.versionsOf(index), true);
      }
      upTo(page.id, layout.longVersions, false);
      raw.exec("COMMIT");
    },
  };
}

function withRaw(file: VersionFile, run: (raw: DatabaseSync) => void): void {
  const raw = new DatabaseSync(file.path);
  try {
    run(raw);
  } finally {
    raw.close();
  }
}

function statOf(db: DatabaseSync, index: string): number[] | undefined {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").get();
  if (!table) return undefined;
  const row = db.prepare("SELECT stat FROM sqlite_stat1 WHERE idx = ?").get(index) as { stat: string } | undefined;
  return row?.stat.split(" ").map(Number);
}

function rowCount(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(*) AS count FROM knowledge_page_versions").get() as { count: number }).count;
}

/** A 1.7 file: migration 58 and its list index undone, as before the upgrade to 1.8. */
function asBeforeTheListIndex(raw: DatabaseSync): void {
  undoMigrationsAfter(raw, PAGE_LIST_INDEX_MIGRATION - 1);
}

/**
 * The red team's N1 file: analyzed while each page had one version, grown, upgraded; then the new index alone is
 * analyzed (what round 2's upgrade step did; a later partial ANALYZE leaves the same state).
 */
function differentAges(file: VersionFile, longVersions: number): void {
  withRaw(file, (raw) => {
    file.grow(raw, { pages: 300, versionsOf: () => 1, longVersions: 1 });
    asBeforeTheListIndex(raw);
    raw.exec("ANALYZE");
    file.grow(raw, { pages: 300, versionsOf: (index) => 2 + (index % 5), longVersions });
  });
  new WorkIntelligenceStore(file.path, file.options).close();
  withRaw(file, (raw) => raw.exec(`ANALYZE ${LIST_INDEX}`));
}

const STATES: StatisticsState[] = [
  {
    name: "no statistics (a new file)",
    build: (file) => withRaw(file, (raw) => file.grow(raw, FULL)),
    check: (db) => expect(statOf(db, UNIQUE_INDEX)).toBeUndefined(),
    unpinnedReadsRows: [],
  },
  {
    name: "a fresh ANALYZE (Database maintenance)",
    build: (file) =>
      withRaw(file, (raw) => {
        file.grow(raw, FULL);
        raw.exec("ANALYZE");
      }),
    check: (db) => expect(statOf(db, LIST_INDEX)?.[0]).toBe(rowCount(db)),
    unpinnedReadsRows: [],
  },
  {
    name: "statistics taken while the table was small, kept as it grew",
    build: (file) =>
      withRaw(file, (raw) => {
        file.grow(raw, { pages: 10, versionsOf: FULL.versionsOf, longVersions: 3 });
        raw.exec("ANALYZE");
        file.grow(raw, FULL);
      }),
    check: (db) => {
      expect(statOf(db, LIST_INDEX)?.[0]).toBeLessThan(rowCount(db) / 10);
      expect(statOf(db, UNIQUE_INDEX)?.[0]).toBe(statOf(db, LIST_INDEX)?.[0]);
    },
    unpinnedReadsRows: [],
  },
  {
    name: "statistics taken when the table held one row, kept as it grew",
    build: (file) =>
      withRaw(file, (raw) => {
        raw.exec("ANALYZE");
        file.grow(raw, FULL);
      }),
    check: (db) => {
      expect(statOf(db, LIST_INDEX)?.[0]).toBe(1);
      expect(statOf(db, UNIQUE_INDEX)?.[0]).toBe(1);
    },
    unpinnedReadsRows: ["first page", "later page", "previous-version seek"],
  },
  {
    name: "statistics older than the list index (an analyzed 1.7 file, upgraded)",
    build: (file) =>
      withRaw(file, (raw) => {
        file.grow(raw, { ...FULL, longVersions: 30 });
        asBeforeTheListIndex(raw);
        raw.exec("ANALYZE");
      }),
    check: (db) => {
      expect(statOf(db, LIST_INDEX)).toBeUndefined();
      expect(statOf(db, UNIQUE_INDEX)?.[0]).toBe(rowCount(db));
    },
    unpinnedReadsRows: ["first page"],
  },
  {
    name: "statistics of different ages on the one table",
    build: (file) => differentAges(file, 60),
    check: (db) => {
      expect(statOf(db, LIST_INDEX)?.[0]).toBe(rowCount(db));
      expect(statOf(db, UNIQUE_INDEX)?.[0]).toBeLessThan(rowCount(db) / 2);
    },
    unpinnedReadsRows: ["first page", "later page", "previous-version seek"],
  },
];

function cursorOf(completeness: Completeness): string | undefined {
  return "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function listed(result: KnowledgePageVersionListResult) {
  if (result.outcome !== "knowledge_page_version_list") throw new Error(result.outcome);
  return result;
}

/** The text of the one statement matching `pattern` that `run` executed. */
function statementOf(db: DatabaseSync, pattern: RegExp, run: () => unknown): string {
  const { totals } = withReadProbe(db, run);
  const found = [...totals.bySql.keys()].filter((sql) => pattern.test(sql));
  if (found.length !== 1) throw new Error(`Expected one statement matching ${pattern}, saw ${found.length}`);
  return found[0]!;
}

function planOf(db: DatabaseSync, sql: string): string {
  // Unbound parameters plan as NULL; the plan does not depend on their values.
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
    .map((row) => row.detail)
    .join("\n");
}

/** The first page, a later page and the previous-version seek, as the store runs them. */
function versionReads(store: WorkIntelligenceStore, pageId: string): Record<string, string> {
  const db = handle(store);
  const first = listed(store.listKnowledgePageVersions(pageId, { limit: 10 }));
  const cursor = cursorOf(first.completeness)!;
  return {
    "first page": statementOf(db, LIST_STATEMENT, () => store.listKnowledgePageVersions(pageId, { limit: 10 })),
    "later page": statementOf(db, LIST_STATEMENT, () => store.listKnowledgePageVersions(pageId, { limit: 10, cursor })),
    "previous-version seek": statementOf(db, SEEK_STATEMENT, () =>
      store.getKnowledgePageVersion({ pageId, versionId: first.versions[0]!.id }),
    ),
  };
}

describe("version list plans in every statistics state", () => {
  for (const state of STATES) {
    it(`reads the list and the previous version from the covering list index: ${state.name}`, () => {
      const file = versionFile("x".repeat(2000));
      state.build(file);
      const store = new WorkIntelligenceStore(file.path, file.options);
      try {
        const db = handle(store);
        state.check(db);
        for (const [read, sql] of Object.entries(versionReads(store, file.pageId))) {
          expect(sql, read).not.toContain("sections_json");
          const plan = planOf(db, sql);
          expect(plan, `${read}: ${plan}`).toMatch(new RegExp(`SEARCH v USING COVERING INDEX ${LIST_INDEX}`));
          expect(plan, `${read}: ${plan}`).not.toMatch(/TEMP B-TREE/);
          // The state is the one named: here the planner left alone would (or would not) read the rows.
          const unpinned = planOf(db, sql.replace(PIN, "knowledge_page_versions v"));
          expect(unpinned.includes(`COVERING INDEX ${LIST_INDEX}`), `${read} unpinned: ${unpinned}`).toBe(
            !state.unpinnedReadsRows.includes(read),
          );
        }
      } finally {
        store.close();
      }
    });
  }
});

/** File bytes one cold read-only connection reads to run `sql` once (Linux `/proc/self/io`, in a child process). */
function bytesRead(path: string, sql: string, parameters: Array<string | number>): { bytes: number; rows: number } {
  const script = `
    import { readFileSync } from "node:fs";
    import { DatabaseSync } from "node:sqlite";
    const [path, sql, parameters] = JSON.parse(process.argv[1]);
    const rchar = () => Number(/rchar: (\\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1]);
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA mmap_size = 0");
    db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
    const statement = db.prepare(sql);
    const before = rchar();
    const rows = statement.all(...parameters);
    const after = rchar();
    process.stdout.write(JSON.stringify({ bytes: after - before, rows: rows.length }));`;
  const output = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script, JSON.stringify([path, sql, parameters])],
    { encoding: "utf8" },
  );
  return JSON.parse(output) as { bytes: number; rows: number };
}

describe.skipIf(process.platform !== "linux")("version list file reads (Linux)", () => {
  it("reads index pages only, not the sections, when the table's statistics differ in age", () => {
    // Every version of the long page holds 24,000 characters; the planner left alone reads them through the rows.
    const file = versionFile("y".repeat(24_000));
    differentAges(file, 200);
    const store = new WorkIntelligenceStore(file.path, file.options);
    let sql: string;
    try {
      sql = statementOf(handle(store), LIST_STATEMENT, () => store.listKnowledgePageVersions(file.pageId));
    } finally {
      store.close();
    }
    const pinned = bytesRead(file.path, sql, [file.pageId, 51]);
    const throughRows = bytesRead(file.path, sql.replace(PIN, `knowledge_page_versions v INDEXED BY ${UNIQUE_INDEX}`), [
      file.pageId,
      51,
    ]);
    expect(pinned.rows).toBe(51);
    expect(throughRows.rows).toBe(51);
    // Measured 12 KB from the list index and 1.27 MB through the rows (versions red team round 2).
    expect(pinned.bytes, `list ${pinned.bytes} B, rows ${throughRows.bytes} B`).toBeLessThan(64 * 1024);
    expect(throughRows.bytes, `list ${pinned.bytes} B, rows ${throughRows.bytes} B`).toBeGreaterThan(512 * 1024);
  });
});
