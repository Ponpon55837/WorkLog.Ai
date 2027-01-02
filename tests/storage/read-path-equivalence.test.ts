import { rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { ftsTermExpression } from "../../packages/storage/src/search-text.js";
import { type SessionConditions, withWords } from "../../packages/storage/src/session-text-predicate.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { inRange } from "../helpers/calendar-range.js";
import { chunkTable } from "../helpers/indexed-chunks.js";
import { observeReads } from "../helpers/observe-reads.js";
import { SEARCH_PATH_ROWS_SQL } from "../helpers/search-path-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
const FIXED_NOW = new Date("2026-06-01T08:00:00.000Z");
const WORDS = ["kiln", "glaze", "ferry", "manifest", "harbor", "crane", "orchard", "ledger", "beacon", "lantern"];
const CJK = ["茶葉倉庫濕度", "圖書館條碼", "診所叫號換日"];

type ScoreTerms = (terms: string[], accumulator: unknown, options: unknown) => { idf: number[]; totalIdf: number };

interface SearchIndexInternals {
  db: DatabaseSync;
  scoreTerms: ScoreTerms;
  scopeClause(alias: string, options: unknown): { clause: string; parameters: string[] };
}

interface ScoredRow {
  id: number;
  doc_type: string;
  doc_id: string;
  project_id: string;
  field: string;
  heading: string | null;
  weight: number;
  doc_date: string;
  is_primary_raw: number;
  score: number;
}

interface Accumulated {
  terms: Set<number>;
  structuredTerms: Set<number>;
  fieldScore: number;
  fields: Map<string, number>;
  bestRaw?: { id: number; score: number; heading: string };
  bestChunk?: { id: number; score: number; field: string };
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const directory = makeTemporaryDirectory("work-intelligence-read-eq-");
  tempDirs.push(directory);
  return directory;
}

function openStore(databasePath: string): WorkIntelligenceStore {
  const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
  stores.push(store);
  return store;
}

function searchIndexOf(store: WorkIntelligenceStore): SearchIndexInternals {
  return (store as unknown as { searchIndex: SearchIndexInternals }).searchIndex;
}

function finalize(
  store: WorkIntelligenceStore,
  root: string,
  key: string,
  input: Partial<FinalizeSessionInput>,
): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: "Routine maintenance.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...input,
  });
  if (result.outcome !== "finalized") {
    throw new Error(`Expected ${key} to finalize, got ${result.outcome}`);
  }
  return result.session.id;
}

function seedCorpus(): { store: WorkIntelligenceStore; databasePath: string; roots: string[] } {
  const directory = tempDir();
  const databasePath = join(directory, "corpus.sqlite");
  const store = openStore(databasePath);
  const roots = ["apiary", "burrow", "paused"].map((name) => join(directory, name));
  const projects = roots.map((root, index) => store.addProject(`Project ${index}`, root));
  for (const project of projects.slice(0, 2)) store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00.000Z"), toFake: ["Date"] });
  for (let index = 0; index < 48; index += 1) {
    const root = roots[index % 2]!;
    const first = WORDS[index % WORDS.length]!;
    const second = WORDS[(index * 3 + 1) % WORDS.length]!;
    if (index % 4 !== 0) vi.setSystemTime(new Date(Date.UTC(2026, 2, 1 + index, 9)));
    finalize(store, root, `corpus-${index}`, {
      title: `${first} ${second} ${index % 5 === 0 ? CJK[index % CJK.length] : "maintenance"}`,
      summary: `The ${first} endpoint ${index % 3 === 0 ? "performance" : "routing"} work touched the ${second}.`,
      workSummary: {
        outcomes: [`${second} ${first} fixed`],
        scope: [],
        decisions: index % 6 === 0 ? [`Keep the ${first} API stable`] : [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [`src/${first}/index.ts`, `src/${second}/${first}.ts`],
      ...(index % 7 === 0
        ? { handoffContent: `# Notes\n## ${second}\nThe ${first} ${second} beacon was checked.\n## Other\n${CJK[0]}` }
        : {}),
    });
  }
  for (let index = 0; index < 12; index += 1) {
    const root = roots[index % 2]!;
    const word = WORDS[index % WORDS.length]!;
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `knowledge-${index}`,
        kind: index % 2 === 0 ? "gotcha" : "pattern",
        title: `${word} ${WORDS[(index + 2) % WORDS.length]} rule ${index}`,
        body: `When the ${word} test runs, check the ${WORDS[(index + 5) % WORDS.length]} config first.`,
        tags: [word],
        appliesTo: [`src/${word}/**`],
      },
      "agent",
    );
  }
  vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
  return { store, databasePath, roots };
}

function originalScoreTerms(
  this: SearchIndexInternals,
  terms: string[],
  accumulator: (type: string, id: string, projectId: string, date: string) => Accumulated,
  options: unknown,
): { idf: number[]; totalIdf: number } {
  chunkTable(this.db);
  const totalChunks = (this.db.prepare("SELECT COUNT(*) AS count FROM search_chunks").get() as { count: number }).count;
  const matchStatement = this.db.prepare("SELECT rowid AS id FROM search_fts WHERE search_fts MATCH ?");
  const termSets = terms.map(
    (term) => new Set((matchStatement.all(ftsTermExpression(term)) as Array<{ id: number }>).map((row) => row.id)),
  );
  const idf = termSets.map((set) => Math.log(1 + (totalChunks - set.size + 0.5) / (set.size + 0.5)));
  const totalIdf = idf.reduce((sum, value) => sum + value, 0);
  if (totalIdf === 0) return { idf, totalIdf };
  const { clause, parameters } = this.scopeClause("c", options);
  const rows = this.db
    .prepare(
      `SELECT c.id, c.doc_type, c.doc_id, c.project_id, c.field, c.heading, c.weight, c.doc_date, c.content_hash,
              CASE WHEN c.content_hash IS NULL THEN 1 WHEN c.id = (
                SELECT primary_chunk.id FROM search_chunks primary_chunk
                WHERE primary_chunk.project_id = c.project_id AND primary_chunk.content_hash = c.content_hash
                  AND primary_chunk.field = 'raw'
                ORDER BY primary_chunk.doc_date ASC, primary_chunk.doc_id ASC, primary_chunk.id ASC LIMIT 1
              ) THEN 1 ELSE 0 END AS is_primary_raw,
              -bm25(search_fts) AS score
       FROM search_fts
       CROSS JOIN search_chunks c ON c.id = search_fts.rowid
       JOIN projects p ON p.id = c.project_id
       LEFT JOIN knowledge k ON c.doc_type = 'knowledge' AND k.id = c.doc_id
       WHERE search_fts MATCH ? AND ${clause}`,
    )
    .all(terms.map(ftsTermExpression).join(" OR "), ...parameters) as unknown as ScoredRow[];
  for (const row of rows) {
    const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
    termSets.forEach((set, index) => {
      if (set.has(row.id)) {
        doc.terms.add(index);
        if (row.field !== "raw") doc.structuredTerms.add(index);
      }
    });
    const rawWeight = row.field === "raw" && !row.is_primary_raw ? 0.1 : 1;
    const score = Math.max(0, row.score) * row.weight * rawWeight;
    if (row.field === "raw") {
      if (!doc.bestRaw || score > doc.bestRaw.score) doc.bestRaw = { id: row.id, score, heading: row.heading ?? "" };
    } else {
      doc.fieldScore += score;
      if (row.field !== "title" && (!doc.bestChunk || score > doc.bestChunk.score)) {
        doc.bestChunk = { id: row.id, score, field: row.field };
      }
    }
    doc.fields.set(row.field, (doc.fields.get(row.field) ?? 0) + score);
  }
  return { idf, totalIdf };
}

function withOriginalScoreTerms<T>(store: WorkIntelligenceStore, read: () => T): T {
  const index = searchIndexOf(store);
  const current = index.scoreTerms;
  index.scoreTerms = originalScoreTerms as unknown as ScoreTerms;
  try {
    return read();
  } finally {
    index.scoreTerms = current;
  }
}

describe("recall ranking with per-term counts", () => {
  it("returns exactly the original ranking for recall, relaxed Knowledge search, and focused context", () => {
    const { store, roots } = seedCorpus();
    const recallInputs: Array<Parameters<WorkIntelligenceStore["recall"]>[0]> = [
      { q: "kiln", limit: 20 },
      { q: "kiln zzyzx", limit: 20 },
      { q: "kiln glaze ferry", limit: 20 },
      { q: "manifest harbor crane orchard ledger beacon lantern", limit: 50 },
      { q: "endpoint performance", limit: 20 },
      { q: "茶葉倉庫濕度", limit: 20 },
      { q: "beacon checked", projectRoot: roots[0], limit: 10 },
      { q: "glaze", paths: [join(roots[1]!, "src/glaze/index.ts")], limit: 10 },
      { q: "orchard ledger", from: "2026-03-10", to: "2026-03-30", limit: 10 },
      { q: "zzyzx qqqq", limit: 10 },
      { q: "lant", limit: 10 },
    ];
    for (const input of recallInputs) {
      const current = store.recall(input);
      expect(current.outcome).toBe("recall");
      expect(withOriginalScoreTerms(store, () => store.recall(input))).toEqual(current);
    }
    const knowledgeQueries = ["kiln config", "beacon zzyzx", "lantern test ferry src/kiln/index.ts", "qqqq", "rule"];
    for (const q of knowledgeQueries) {
      for (const projectRoot of [roots[0], undefined]) {
        const current = store.searchKnowledgeForAgent({ q, ...(projectRoot ? { projectRoot } : {}) });
        expect(
          withOriginalScoreTerms(store, () =>
            store.searchKnowledgeForAgent({ q, ...(projectRoot ? { projectRoot } : {}) }),
          ),
        ).toEqual(current);
      }
    }
    const focus = { task: "kiln glaze endpoint performance", paths: [join(roots[0]!, "src/kiln/index.ts")] };
    expect(withOriginalScoreTerms(store, () => store.getContext(roots[0], focus))).toEqual(
      store.getContext(roots[0], focus),
    );
  });

  it("counts the same chunks per term as reading every matching rowid", () => {
    const { store } = seedCorpus();
    store.recall({ q: "kiln", limit: 1 });
    const db = searchIndexOf(store).db;
    for (const word of [...WORDS, "茶葉", "lant", "zzyzx"]) {
      const expression = ftsTermExpression(word);
      const rows = db.prepare("SELECT rowid FROM search_fts WHERE search_fts MATCH ?").all(expression);
      expect(db.prepare("SELECT COUNT(*) AS count FROM search_fts WHERE search_fts MATCH ?").get(expression)).toEqual({
        count: rows.length,
      });
    }
  });
});

describe("a just written record", () => {
  it("keeps a just-finalized Session searchable on the next read", () => {
    const { store, roots } = seedCorpus();
    store.recall({ q: "kiln", limit: 1 });
    finalize(store, roots[0]!, "fresh", { title: "Heliotrope siphon calibration" });
    const result = store.recall({ q: "heliotrope siphon", limit: 5 });
    expect(result.outcome === "recall" ? result.hits.map((hit) => hit.title) : []).toEqual([
      "Heliotrope siphon calibration",
    ]);
  });
});

describe("Session list text query in one scan", () => {
  it("returns the same items, total, and clamped page info as the COUNT plus LIMIT/OFFSET reads", () => {
    const { store, roots } = seedCorpus();
    const context = store.getContext(roots[0]);
    const projectId = context.outcome === "context" ? context.project?.id : undefined;
    expect(projectId).toBeDefined();
    const db = searchIndexOf(store).db;
    const sessions = (store as unknown as { sessions: { listTextQueryPage: unknown } }).sessions;
    const current = sessions.listTextQueryPage;
    const cases = [
      { query: "kiln", page: 1, pageSize: 5 },
      { query: "kiln", page: 3, pageSize: 5 },
      { query: "kiln", page: 999, pageSize: 5 },
      { query: "kiln", pageSize: 0 },
      { query: "glaze beacon", page: 1, pageSize: 20 },
      { query: "orchard", projectId, trackedOnly: true, page: 2, pageSize: 3 },
      { query: "src/kiln", page: 1, pageSize: 10 },
      { query: "zzqx", page: 1, pageSize: 20 },
      { query: "routing", voided: "include" as const, from: "2026-03-05", to: "2026-03-25", page: 1, pageSize: 4 },
    ];
    const results = cases.map((options) => inRange(store.listSessionsPage(options)));
    sessions.listTextQueryPage = function (
      this: {
        buildPageInfo: (
          page?: number,
          pageSize?: number,
          total?: number,
          max?: number,
        ) => { page: number; pageSize: number };
        mapSession: (row: unknown) => unknown;
      },
      options: { page?: number; pageSize?: number },
      filter: SessionConditions & { terms: string[] },
    ) {
      const { clauses, parameters } = withWords(filter, filter.terms);
      const where = `WHERE ${clauses.join(" AND ")}`;
      const total = db
        .prepare(`SELECT COUNT(*) AS count FROM sessions s JOIN projects p ON p.id = s.project_id ${where}`)
        .get(...parameters) as { count: number };
      const pageInfo = this.buildPageInfo(options.page, options.pageSize, total.count, 100);
      const rows = db
        .prepare(
          `SELECT s.*, p.name AS project_name FROM sessions s JOIN projects p ON p.id = s.project_id ${where}
           ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ? OFFSET ?`,
        )
        .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize);
      return { outcome: "sessions", items: rows.map(this.mapSession), pageInfo };
    };
    try {
      expect(cases.map((options) => store.listSessionsPage(options))).toEqual(results);
    } finally {
      sessions.listTextQueryPage = current;
    }
    expect(results[0]?.items).toHaveLength(5);
    expect(results[2]?.pageInfo.page).toBe(results[2]?.pageInfo.totalPages);
  });
});

describe("the dashboard summary", () => {
  it("reads no event and answers no count of them", () => {
    const { store } = seedCorpus();
    const { result, reads } = observeReads(searchIndexOf(store).db, () => store.getDashboardSummary());
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter(({ sql }) => sql.includes("work_events"))).toEqual([]);
    expect(Object.keys(result).sort()).toEqual([
      "activeProjects",
      "finalizedSessions",
      "recentSessions",
      "trackedProjects",
    ]);
  });
});

describe("join-order rewrites", () => {
  it("lists, counts, and groups the same rows as the plain joins", () => {
    const { store } = seedCorpus();
    const db = searchIndexOf(store).db;
    db.exec("UPDATE sessions SET voided_at = '2026-05-01T00:00:00.000Z' WHERE rowid IN (2, 9)");
    for (const limit of [1, 6, 12, 200]) {
      expect(store.listSessions({ limit, trackedOnly: true })).toEqual(
        store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: limit }).items,
      );
    }
    store.recall({ q: "kiln", limit: 1 });
    const touched = (from: string) =>
      db
        .prepare(
          `SELECT DISTINCT sp.project_id, sp.path, s.id FROM ${from} JOIN projects p ON p.id = sp.project_id
           WHERE sp.doc_type = 'session' AND sp.weight >= 1 AND p.status = 'tracked' AND s.voided_at IS NULL
             AND s.completed_at >= ? AND s.completed_at < ? ORDER BY 1, 2, 3`,
        )
        .all("2026-03-05T00:00:00.000Z", "2026-03-30T00:00:00.000Z");
    const periodRows = touched(
      `sessions s CROSS JOIN (${SEARCH_PATH_ROWS_SQL}) sp ON sp.doc_type = 'session' AND sp.doc_id = s.id`,
    );
    expect(periodRows.length).toBeGreaterThan(0);
    expect(periodRows).toEqual(touched(`(${SEARCH_PATH_ROWS_SQL}) sp JOIN sessions s ON s.id = sp.doc_id`));
  });
});

describe("the text of the pages shared within one context read", () => {
  it("is read once per getContext and again on the next call", () => {
    const { store, roots } = seedCorpus();
    // The first read of this helper builds the projections.
    store.getContext(roots[0]);
    const texts = () => {
      const { value, totals } = withReadProbe(searchIndexOf(store).db, () =>
        store.getContext(roots[0], { task: "kiln vent" }),
      );
      expect(value.outcome).toBe("context");
      return [...totals.bySql].flatMap(([sql, { executions }]) =>
        sql.includes("knowledge_pages k INDEXED BY idx_knowledge_pages_project_slug ON k.project_id = ids.value")
          ? [executions]
          : [],
      );
    };
    expect([texts(), texts()]).toEqual([[1], [1]]);
  });
});
