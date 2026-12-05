import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NAMED_READ_INDEXES,
  indexDefinition,
  namedIndexForm,
  type NamedReadIndex,
} from "../../packages/storage/src/database-schema.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { capture, expectBoundedPlan, inBothStatStates, planFacts, type StatState } from "../helpers/query-plan.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";

const SESSIONS = /FROM sessions s\b/;

function seeded() {
  const f = fixture();
  const big = f.project("big");
  const small = f.project("small");
  f.finalize(big, "seed-big", { completedAt: "2026-01-01T00:00:00.000Z", files: ["src/a.ts"] });
  f.finalize(small, "seed-small", { completedAt: "2026-01-01T00:00:00.000Z", files: ["src/a.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'seed-big'").get() as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "sessions", template);
  f.db.exec("BEGIN");
  for (let index = 0; index < 1200; index += 1) {
    const stamp = new Date(Date.UTC(2026, 0, 2) + index * 60_000).toISOString();
    const project = index % 12 === 0 ? small : big;
    add({
      id: `rs-${String(index).padStart(5, "0")}`,
      project_id: project.id,
      idempotency_key: `rs-${index}`,
      external_session_id: null,
      completed_at: stamp,
      created_at: stamp,
      updated_at: stamp,
      commit_sha: index === 7 ? "abcdef1234567" : null,
      agent_client: index % 40 === 0 ? "rare-agent" : "codex",
      // A share of voided rows, so the live-only index is not the whole table.
      voided_at: index % 10 === 3 ? stamp : null,
    });
  }
  f.db.exec("COMMIT");
  return { f, big, small };
}

/** Each read the Sessions list performs, as a function of the fixture, with the access it must use. */
function reads(f: ReturnType<typeof fixture>, big: { id: string }) {
  const cursorOf = (options: Record<string, unknown>) => {
    const first = f.store.listSessionsByCursor(options, { limit: 20 });
    if (first.outcome !== "sessions" || first.completeness.state !== "partial") throw new Error("Expected a cursor.");
    return (first.completeness as { nextCursor: string }).nextCursor;
  };
  const scoped = { projectId: big.id, trackedOnly: true };
  const everything = { trackedOnly: true };
  const scopedCursor = cursorOf(scoped);
  const everythingCursor = cursorOf(everything);
  return {
    "cursor, first page, one project": () => f.store.listSessionsByCursor(scoped, { limit: 20 }),
    "cursor, later page, one project": () => f.store.listSessionsByCursor(scoped, { cursor: scopedCursor, limit: 20 }),
    "cursor, first page, all projects": () => f.store.listSessionsByCursor(everything, { limit: 20 }),
    "cursor, later page, all projects": () =>
      f.store.listSessionsByCursor(everything, { cursor: everythingCursor, limit: 20 }),
    "cursor, date range": () =>
      f.store.listSessionsByCursor({ ...scoped, from: "2026-01-02", to: "2026-01-03" }, { limit: 20 }),
    // Narrow filters over every project keep the completion-index hint: without it the planner skip-scans the
    // project-first index and sorts every live Session (measured), so the hint is never worse. A rare value still walks
    // the index to its end; the scale bench lists those shapes as known growth violations.
    "cursor, all projects, voided only": () =>
      f.store.listSessionsByCursor({ ...everything, voided: "only" }, { limit: 20 }),
    "cursor, all projects, one Agent": () =>
      f.store.listSessionsByCursor({ ...everything, agentClient: "rare-agent" }, { limit: 20 }),
    "cursor, all projects, text": () => f.store.listSessionsByCursor({ ...everything, query: "seed" }, { limit: 20 }),
    "page numbers, all projects, one Agent": () =>
      f.store.listSessionsPage({ ...everything, agentClient: "rare-agent", page: 1, pageSize: 20 }),
    "page numbers, one project": () => f.store.listSessionsPage({ ...scoped, page: 3, pageSize: 20 }),
    "page numbers, all projects": () => f.store.listSessionsPage({ ...everything, page: 3, pageSize: 20 }),
  };
}

const PROJECT_PAGE = /^idx_sessions_project_voided_completed$/;
/**
 * The seek each read's page (and exact total) must make, by the columns it bounds; undefined for a read that walks the
 * completion index under its LIMIT and seeks nothing. A date range may use either project index: without statistics
 * the planner picks (project_id, completed_at, walk_seq), after ANALYZE (project_id, voided_at, completed_at, ...).
 */
const SEEKS: Record<
  string,
  { page?: { index: RegExp; columns: string[] }; total?: { index: RegExp; columns: string[] } }
> = {
  "cursor, first page, one project": { page: { index: PROJECT_PAGE, columns: ["project_id"] } },
  "cursor, later page, one project": {
    page: { index: PROJECT_PAGE, columns: ["project_id", "completed_at", "walk_seq"] },
  },
  "cursor, first page, all projects": {},
  "cursor, later page, all projects": {
    page: { index: /^idx_sessions_completed$/, columns: ["completed_at", "walk_seq"] },
  },
  "cursor, date range": { page: { index: /^idx_sessions_project_/, columns: ["project_id", "completed_at"] } },
  "cursor, all projects, voided only": {},
  "cursor, all projects, one Agent": {},
  "cursor, all projects, text": {},
  "page numbers, all projects, one Agent": {
    total: { index: /^idx_sessions_agent_client_project$/, columns: ["agent_client"] },
  },
  "page numbers, one project": {
    page: { index: PROJECT_PAGE, columns: ["project_id"] },
    total: { index: PROJECT_PAGE, columns: ["project_id"] },
  },
  "page numbers, all projects": { total: { index: PROJECT_PAGE, columns: ["project_id"] } },
};

function checkPlans(f: ReturnType<typeof fixture>, big: { id: string }, state: StatState) {
  for (const [name, read] of Object.entries(reads(f, big))) {
    const calls = capture(f.db, SESSIONS, () => read());
    expect(calls.length, name).toBeGreaterThan(0);
    for (const call of calls) {
      const isCount = /COUNT\(\*\)/.test(call.sql);
      const label = `${name}${isCount ? " (total)" : ""}, ${state}`;
      const facts = expectBoundedPlan(f.db, call, SEEKS[name]?.[isCount ? "total" : "page"], label);
      expect(facts.detail, label).toMatch(/USING (COVERING )?INDEX idx_sessions/);
      // The exact total reads only the index: it never touches a Session row. A filter on a column outside the index
      // (the Agent) reads the rows it counts; exact totals become counters in Phase 3.
      if (isCount && !name.includes("one Agent")) expect(facts.detail, label).toContain("COVERING INDEX idx_sessions");
    }
  }
}

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Product source: every package's and app's `src`, in any language a statement could be written in. */
const PRODUCT_SOURCE = /\.(?:ts|mts|cts|js|mjs|cjs|vue)$/;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : sourceFiles(path);
    return PRODUCT_SOURCE.test(entry.name) ? [path] : [];
  });
}

function productSources(): Array<{ path: string; text: string }> {
  return ["packages", "apps"]
    .flatMap((group) =>
      readdirSync(join(repository, group), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(repository, group, entry.name, "src")),
    )
    .filter((directory) => existsSync(directory))
    .flatMap(sourceFiles)
    .map((path) => ({ path, text: readFileSync(path, "utf8") }));
}

/** The form a named index has in a database: its definition, or `origin pk` for a primary-key index. */
function namedIndexFormIn(db: DatabaseSync, name: NamedReadIndex): string | undefined {
  const entry: { table: string; sql: string } | { table: string; origin: "pk" } = NAMED_READ_INDEXES[name];
  if ("origin" in entry) {
    const row = db.prepare("SELECT origin FROM pragma_index_list(?) WHERE name = ?").get(entry.table, name) as
      { origin: string } | undefined;
    return row ? `origin ${row.origin}` : undefined;
  }
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(name) as
    { sql: string } | undefined;
  return row ? indexDefinition(row.sql) : undefined;
}

/** The named indexes a migration creates; the primary-key ones cannot be dropped. */
type CreatedNamedIndex = {
  [K in NamedReadIndex]: (typeof NAMED_READ_INDEXES)[K] extends { sql: string } ? K : never;
}[NamedReadIndex];

describe("Sessions list query plans", () => {
  it("names indexes only through the list that opening a database puts back in their current form", () => {
    const sources = productSources();
    expect(
      sources.some(({ path }) => path.includes(join("apps", "server", "src"))),
      "apps are read",
    ).toBe(true);
    // Every hint is built by `throughIndex`, whose names are the list's keys (a type error otherwise). SQL keywords
    // ignore case and spacing, so neither does this.
    for (const { path, text } of sources) {
      if (!path.endsWith(join("storage", "src", "database-schema.ts"))) {
        expect(text, path).not.toMatch(/\bINDEXED\s+BY\b/i);
      }
    }
    // A name reaches `throughIndex` as a string literal, directly or through a variable (a range that picks one of
    // two indexes), so every listed name appears as a literal somewhere outside the list.
    const named = new Set(
      sources
        .filter(({ path }) => !path.endsWith(join("storage", "src", "database-schema.ts")))
        .flatMap(({ text }) => [...text.matchAll(/(["'`])(\w+)\1/g)].map((match) => match[2]!))
        .filter((literal) => Object.hasOwn(NAMED_READ_INDEXES, literal)),
    );
    expect([...named].sort(), "every listed index is used").toEqual(Object.keys(NAMED_READ_INDEXES).sort());
  });

  it("has every named index in its current form after an upgrade, and puts each back after it is dropped", () => {
    const root = mkdtempSync(join(tmpdir(), "wi-named-indexes-"));
    try {
      const options = { backup: { directory: join(root, "backups") } };
      const path = join(root, "work.sqlite");
      const projectRoot = join(root, "project");
      let store = new WorkIntelligenceStore(path, options);
      const project = store.addProject("Named indexes", projectRoot);
      store.updateProject(project.id, { status: "tracked" });
      store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
      store.saveKnowledgePage({
        projectRoot,
        slug: "architecture",
        idempotencyKey: "named-indexes-page",
        sections: [{ heading: "Layout", content: "資料不足", sourceSessionIds: [] }],
      });
      const pageId = (store.databaseHandle.prepare("SELECT id FROM knowledge_pages").get() as { id: string }).id;
      // Knowledge to list, so the trust counts read the feedback index.
      store.recordKnowledge({
        projectRoot,
        idempotencyKey: "named-indexes-knowledge",
        kind: "gotcha",
        title: "Named index gotcha",
        body: "A listed Knowledge item.",
      });
      // A live Session, so the graph page reads its Knowledge, Evidence and links.
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: "named-indexes-session",
        title: "Named index Session",
        summary: "A listed Session.",
        completedAt: "2026-01-02T00:00:00.000Z",
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      // Knowledge citing a paused project's Session, more than a page of 3 holds, so a later page reads its anchor row.
      const otherRoot = join(root, "other");
      const other = store.addProject("Named indexes elsewhere", otherRoot);
      store.updateProject(other.id, { status: "tracked" });
      const elsewhere = store.finalizeSession({
        projectRoot: otherRoot,
        idempotencyKey: "named-indexes-elsewhere",
        title: "Elsewhere",
        summary: "A Session of another project.",
        completedAt: "2026-01-01T00:00:00.000Z",
      });
      if (elsewhere.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      store.updateProject(other.id, { status: "paused" });
      for (let index = 0; index < 3; index += 1) {
        const recorded = store.recordKnowledge({
          projectRoot,
          idempotencyKey: `named-indexes-foreign-${index}`,
          kind: "gotcha",
          title: `Foreign ${index}`,
          body: "Cites another project's Session.",
        });
        if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
        store.databaseHandle
          .prepare("UPDATE knowledge SET session_id = ? WHERE id = ?")
          .run(elsewhere.session.id, recorded.knowledge.id);
      }
      store.close();
      // The read that names each index; it fails with "no such index" when the index is missing.
      const reads: Record<CreatedNamedIndex, (opened: WorkIntelligenceStore) => unknown> = {
        idx_sessions_completed: (opened) => opened.listSessionsByCursor({ trackedOnly: true }, { limit: 5 }),
        idx_agent_review_items_effective: (opened) => opened.listAgentReviewedKnowledge({ limit: 5 }),
        idx_agent_review_items_project_kind_decided: (opened) => opened.listAgentReviewedKnowledge({ limit: 5 }),
        idx_knowledge_page_versions_list: (opened) => opened.listKnowledgePageVersions(pageId, { limit: 5 }),
        idx_knowledge_feedback_knowledge_occurred_walk: (opened) => opened.searchKnowledge({ projectRoot }),
        idx_session_links_from_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_session_links_to_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_knowledge_session_active: (opened) => opened.getGraph({ projectId: project.id }),
        idx_evidence_session_live: (opened) => opened.getGraph({ projectId: project.id }),
        idx_knowledge_project_status_updated_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_knowledge_project_unattached: (opened) => opened.getGraph({ projectId: project.id }),
        idx_sessions_project_voided_walk: (opened) => opened.getGraph({ projectId: project.id }),
        ux_knowledge_walk_seq: (opened) => {
          const first = opened.getGraph({ pageSize: 3 });
          if (first.outcome !== "graph" || first.pageInfo.phase !== "projects" || !first.nextCursor)
            throw new Error("Expected a page that ends among the out-of-scope Knowledge.");
          return opened.getGraph({ pageSize: 3, cursor: first.nextCursor });
        },
      };
      const names = Object.keys(NAMED_READ_INDEXES) as NamedReadIndex[];
      const current = Object.fromEntries(names.map((name) => [name, namedIndexForm(name)]));
      const definitions = (db: DatabaseSync) =>
        Object.fromEntries(names.map((name) => [name, namedIndexFormIn(db, name)]));
      const raw = new DatabaseSync(path);
      expect(definitions(raw), "fresh").toEqual(current);
      undoMigrationsAfter(raw, LAST_RELEASED_SCHEMA_VERSION);
      raw.close();
      store = new WorkIntelligenceStore(path, options);
      expect(definitions(store.databaseHandle), "upgraded").toEqual(current);
      store.close();
      // One at a time, dropped by hand: opening puts it back in its current form (a base-schema index as well, which
      // the base schema alone brings back in its first form) and the read that names it answers.
      for (const name of Object.keys(reads) as CreatedNamedIndex[]) {
        const dropped = new DatabaseSync(path);
        dropped.exec(`DROP INDEX ${name}`);
        dropped.close();
        store = new WorkIntelligenceStore(path, options);
        try {
          expect(definitions(store.databaseHandle), `${name} reopened`).toEqual(current);
          expect(() => reads[name](store), name).not.toThrow();
        } finally {
          store.close();
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads one commit over every project through the commit index, not the completion-index hint", () => {
    const { f } = seeded();
    inBothStatStates(f.db, (state) => {
      const calls = capture(f.db, SESSIONS, () =>
        f.store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: 20 }),
      );
      expect(calls.length, state).toBeGreaterThan(0);
      for (const call of calls) {
        // One commit's Sessions are few, so sorting them is bounded by the seek; the hint must not walk every Session.
        const facts = planFacts(f.db, call);
        expect(facts.ranges, `${state}\n${facts.detail}`).toContainEqual(
          expect.objectContaining({
            index: "idx_sessions_commit_sha",
            columns: expect.arrayContaining(["commit_sha"]),
          }),
        );
        expect(facts.detail, state).not.toContain("idx_sessions_completed");
      }
    });
  });

  it("seek the expected index range with no sort step, without statistics and after ANALYZE", () => {
    const { f, big } = seeded();
    inBothStatStates(f.db, (state) => checkPlans(f, big, state));
  });

  it("order a live project page by the index that ends in the id, so the cursor seek and the sort share it", () => {
    const { f, big } = seeded();
    inBothStatStates(f.db, (state) => {
      const [call] = capture(f.db, SESSIONS, () =>
        f.store.listSessionsByCursor({ projectId: big.id, trackedOnly: true }, { limit: 20 }),
      );
      expectBoundedPlan(f.db, call!, { index: PROJECT_PAGE, columns: ["project_id", "voided_at"] }, state);
    });
  });
});
