import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import { replacesManualText } from "../../packages/storage/src/report-manual-text.js";
import { isGroupedAttentionKind } from "../../packages/core/src/index.js";
import { ATTENTION_STREAMS } from "../../packages/storage/src/attention-streams.js";
import { SESSION_TEXT_UNREADABLE_SQL } from "../../packages/storage/src/session-text-predicate.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { attentionPage, shownReminders } from "../helpers/attention-pages.js";
import { buildProjections, rebuildSearch } from "../helpers/build-projections.js";
import { capture, expectBoundedPlan, planFacts } from "../helpers/query-plan.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SESSIONS = /\bsessions s\b/;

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
    // the index to its end; what that costs a Session is in scale-answer-costs.json.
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
 * completion index under its LIMIT and seeks nothing. A date range may use either project index.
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
    page: { index: PROJECT_PAGE, columns: ["project_id", "completed_at", "walk_seq"] },
  },
  "cursor, date range": { page: { index: /^idx_sessions_project_/, columns: ["project_id", "completed_at"] } },
  "cursor, all projects, voided only": {},
  "cursor, all projects, one Agent": {},
  "page numbers, all projects, one Agent": {
    total: { index: /^idx_sessions_agent_client_project$/, columns: ["agent_client"] },
  },
  "page numbers, one project": {
    page: { index: PROJECT_PAGE, columns: ["project_id"] },
    total: { index: PROJECT_PAGE, columns: ["project_id"] },
  },
  "page numbers, all projects": { total: { index: PROJECT_PAGE, columns: ["project_id"] } },
};

function checkPlans(f: ReturnType<typeof fixture>, big: { id: string }) {
  for (const [name, read] of Object.entries(reads(f, big))) {
    const calls = capture(f.db, SESSIONS, () => read());
    expect(calls.length, name).toBeGreaterThan(0);
    for (const call of calls) {
      const isCount = /COUNT\(\*\)/.test(call.sql);
      if (call.sql.includes("FROM json_each(?) ids")) {
        // The rows of a text page, each by its id once the words have said which.
        expectBoundedPlan(f.db, call, { index: /^sqlite_autoindex_sessions_1$/, columns: ["id"] }, `${name} (rows)`);
        continue;
      }
      const label = `${name}${isCount ? " (total)" : ""}`;
      const facts = expectBoundedPlan(f.db, call, SEEKS[name]?.[isCount ? "total" : "page"], label);
      // A filter that tests rows reads them by their key, in the order another statement merged (`testedInOrder`).
      const byKey = call.sql.includes("ON s.walk_seq = part.value");
      expect(facts.detail, label).toMatch(
        byKey ? /USING INDEX ux_sessions_walk_seq/ : /USING (COVERING )?INDEX idx_sessions/,
      );
      // The exact total reads only the index: it never touches a Session row. A filter on a column outside the index
      // (the Agent) reads the rows it counts, and so do the texts that the words could not be looked for in.
      const readsRows = name.includes("one Agent") || call.sql.includes(SESSION_TEXT_UNREADABLE_SQL);
      if (isCount && !readsRows) expect(facts.detail, label).toContain("COVERING INDEX idx_sessions");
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

/** The form a named index has in a database: its definition, or `origin pk` or `origin u` for a constraint index. */
function namedIndexFormIn(db: DatabaseSync, name: NamedReadIndex): string | undefined {
  const entry: { table: string; sql: string } | { table: string; origin: "pk" | "u" } = NAMED_READ_INDEXES[name];
  if ("origin" in entry) {
    const row = db.prepare("SELECT origin FROM pragma_index_list(?) WHERE name = ?").get(entry.table, name) as
      { origin: string } | undefined;
    return row ? `origin ${row.origin}` : undefined;
  }
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(name) as
    { sql: string } | undefined;
  return row ? indexDefinition(row.sql) : undefined;
}

/** Every statement text `action` prepares on `db`. */
function preparedSql(db: DatabaseSync, action: () => unknown): string[] {
  const texts: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    texts.push(sql);
    return prepare(sql);
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return texts;
}

/** The named indexes a migration creates; the constraint ones cannot be dropped. */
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
    const root = makeTemporaryDirectory("wi-named-indexes-");
    try {
      const options = { backup: { directory: join(root, "backups") } };
      const path = join(root, "work.sqlite");
      const projectRoot = join(root, "project");
      let store = new WorkIntelligenceStore(path, options);
      const project = store.addProject("Named indexes", projectRoot);
      store.updateProject(project.id, { status: "tracked" });
      const finalize = (key: string, completedAt: string) => {
        const result = store.finalizeSession({
          projectRoot,
          idempotencyKey: key,
          title: `Session ${key}`,
          summary: `${key} summary.`,
          completedAt,
          git: { branch: "main", commitSha: "abc1234".padEnd(40, "0") },
          workSummary: { outcomes: ["Done"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
          changedFiles: ["src/a.ts"],
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
        return result.session.id;
      };
      const cited = finalize("named-indexes-cited", "2026-01-01T00:00:00.000Z");
      store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
      store.saveKnowledgePage({
        projectRoot,
        slug: "architecture",
        idempotencyKey: "named-indexes-page",
        sections: [{ heading: "Layout", content: "資料不足", sourceSessionIds: [cited] }],
      });
      // A Session after the page's review, so its context reads the late Sessions (the partial receipt index).
      finalize("named-indexes-later", "2026-01-02T00:00:00.000Z");
      // A voided Session to delete permanently, so the deletion's pending-cleanup check reads the evidence index.
      const deletable = finalize("named-indexes-deletable", "2026-01-02T12:00:00.000Z");
      store.setSessionVoid({ sessionId: deletable, voided: true, reason: "Deleted by the named-index read." });
      const pageId = (store.databaseHandle.prepare("SELECT id FROM knowledge_pages").get() as { id: string }).id;
      // Knowledge to list, so the trust counts read the feedback index.
      store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: "named-indexes-knowledge",
          kind: "gotcha",
          title: "Named index gotcha",
          body: "A listed Knowledge item.",
        },
        "agent",
      );
      const knowledgeId = (
        store.databaseHandle.prepare("SELECT id FROM knowledge WHERE title = 'Named index gotcha'").get() as {
          id: string;
        }
      ).id;
      // A live Session, so the graph page reads its Knowledge, Evidence and links.
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: "named-indexes-session",
        title: "Named index Session",
        summary: "A listed Session.",
        completedAt: "2026-01-02T00:00:00.000Z",
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      store.close();
      // Puts the project's unfinished items away, then lists what is put away.
      const putAwayOutstanding = (opened: WorkIntelligenceStore, projectId: string) => {
        const [item] = shownReminders(attentionPage(opened, { projectId, kind: "outstanding" }).items);
        if (item)
          opened.updateAttentionPreference({
            ...{ projectId, kind: item.kind, sourceId: item.sourceId, sourceRevision: item.sourceRevision },
            expectedRevision: item.preference!.revision,
            action: "hide",
          });
        expect(attentionPage(opened, { projectId, kind: "outstanding", view: "suppressed" }).items).toHaveLength(1);
      };
      const unreportedKnowledgeSave = (opened: WorkIntelligenceStore, key: string) =>
        opened.finalizeSession(
          {
            projectRoot,
            idempotencyKey: `named-indexes-${key}-${Math.random()}`,
            title: "Live Session",
            summary: "A Session saved from its conversation.",
            startedAt: "2026-01-03T00:00:00.000Z",
          },
          { agentClient: "codex" },
        );
      const saveChange = (opened: WorkIntelligenceStore, path: string, day: number) => {
        const saved = opened.finalizeSession({
          projectRoot,
          idempotencyKey: `named-indexes-path-${Math.random()}`,
          title: "Path Session",
          summary: "A Session that changed a file.",
          completedAt: `2026-01-0${day}T00:00:00.000Z`,
          changedFiles: [path],
          verification: { status: "passed" },
        });
        if (saved.outcome !== "finalized") throw new Error("Expected a finalized Session.");
        return saved.session.id;
      };
      // A Knowledge that names a file, a Session that changed it, and that Session voided.
      const keepWaiting = (opened: WorkIntelligenceStore) => {
        const text = `Rule ${Math.random()}`;
        opened.recordKnowledge(
          {
            projectRoot,
            idempotencyKey: text,
            kind: "gotcha",
            title: text,
            body: text,
            appliesTo: ["src/a.ts"],
          },
          "agent",
        );
        const changed = opened.finalizeSession({
          projectRoot,
          idempotencyKey: `named-indexes-waiting-${Math.random()}`,
          title: "Changing Session",
          summary: "A Session that changed the file.",
          changedFiles: ["src/a.ts"],
        });
        if (changed.outcome !== "finalized") throw new Error("Expected a finalized Session.");
        buildProjections(opened);
        opened.setSessionVoid({ sessionId: changed.session.id, voided: true, reason: "x" });
        buildProjections(opened);
      };
      const followPages = (opened: WorkIntelligenceStore) => {
        buildProjections(opened);
        unreportedKnowledgeSave(opened, "pages");
        opened.databaseHandle.exec(
          "UPDATE knowledge_pages SET covered_through_completed_at = '2027-01-01T00:00:00.000Z'",
        );
        for (const change of ["title = title || '.'", "voided_at = '2026-01-05T00:00:00.000Z'", "voided_at = NULL"]) {
          opened.databaseHandle.prepare(`UPDATE sessions SET ${change} WHERE id = ?`).run(cited);
        }
        buildProjections(opened);
      };
      // The read that names each index; it fails with "no such index" when the index is missing.
      const reads: Record<CreatedNamedIndex, (opened: WorkIntelligenceStore) => unknown> = {
        idx_sessions_project_voided_only: (opened) =>
          opened.listSessionsByCursor({ trackedOnly: true, voided: "only" }, { limit: 5 }),
        idx_agent_review_items_effective: (opened) => opened.listAgentReviewedKnowledge({ limit: 5 }),
        idx_agent_review_items_project_kind_decided: (opened) => opened.listAgentReviewedKnowledge({ limit: 5 }),
        idx_knowledge_page_versions_list: (opened) => opened.listKnowledgePageVersions(pageId, { limit: 5 }),
        idx_knowledge_feedback_knowledge_occurred_walk: (opened) => opened.searchKnowledge({ projectRoot }),
        idx_sessions_project_voided_completed: (opened) =>
          opened.listSessionsByCursor({ projectId: project.id, trackedOnly: true }, { limit: 5 }),
        idx_sessions_first_key: (opened) =>
          opened.observeFinalize({ projectRoot, idempotencyKey: "k", title: "Title", summary: "Summary" }),
        idx_deletion_record_key: (opened) =>
          opened.observeFinalize({ projectRoot, idempotencyKey: "k", title: "Title", summary: "Summary" }),
        idx_sessions_long_completed: (opened) => opened.getTimeline({ from: "2026-01-01", to: "2026-01-31" }),
        idx_sessions_id_project: (opened) => {
          saveChange(opened, "src/related.ts", 5);
          const saved = saveChange(opened, "src/related.ts", 6);
          buildProjections(opened);
          return opened.getRelatedWork(saved);
        },
        // An export of a page looks for the first Session that arrived behind its position.
        idx_sessions_project_receipt: (opened) => opened.exportProjectData({ projectIds: [project.id] }),
        idx_sessions_commit_sha: (opened) => opened.listSessionsForAgent({ commitSha: "abc", limit: 5 }),
        idx_outstanding_items_session: (opened) => opened.pendingOutstandingItemsForSessions([cited]),
        // A finalize reads the transitions its Session made (the items it superseded).
        idx_outstanding_item_events_actor: (opened) => unreportedKnowledgeSave(opened, "actor"),
        // The list of what waits: its streams, what a choice about one is compared by, and the choices.
        idx_outstanding_item_events_cleanup_proposal: (opened) => opened.getSessionVoidImpact(cited),
        idx_knowledge_candidates_session: (opened) => opened.getSessionVoidImpact(cited),
        idx_outstanding_item_events_item: (opened) => putAwayOutstanding(opened, project.id),
        idx_attention_preferences_put_away: (opened) => putAwayOutstanding(opened, project.id),
        idx_open_sessions_order: (opened) => opened.getAttention({ projectId: project.id, kind: "outstanding" }),
        idx_session_decisions_open: (opened) => opened.getAttention({ projectId: project.id, kind: "decision" }),
        idx_sessions_missing_details: (opened) => opened.getAttention({ projectId: project.id, kind: "metadata" }),
        idx_outstanding_items_project_status: (opened) => opened.listOutstandingItems({ projectId: project.id }),
        idx_outstanding_items_project_status_walk: (opened) => opened.listOutstandingItemIds({ projectId: project.id }),
        idx_outstanding_cleanup_requests_date: (opened) => opened.listOutstandingCleanupRequests({}),
        idx_outstanding_cleanup_items_page: (opened) => opened.listOutstandingCleanupRequests({}),
        // A new request first looks for the project's open one.
        idx_outstanding_cleanup_active_project: (opened) =>
          opened.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: `named-${Math.random()}` }),
        idx_outstanding_cleanup_proposals_review: (opened) => opened.listOutstandingCleanupRequests({}),
        idx_outstanding_cleanup_evidence_session: (opened) => opened.deleteSession(deletable),
        idx_outstanding_cleanup_evidence_proposal: (opened) => opened.listSessionDecisions({}),
        idx_knowledge_project_status_updated_walk: (opened) =>
          opened.searchKnowledge({ projectRoot, status: "active" }),
        idx_projects_status_updated: (opened) => opened.getGraph({}),
        // A cursor that resumes at a Session finds that Session by its walk position.
        ux_sessions_walk_seq: (opened) => {
          opened.finalizeSession({
            projectRoot,
            idempotencyKey: `named-indexes-wide-${Math.random()}`,
            title: "Wide Session",
            summary: "A Session wider than a page.",
            completedAt: "2026-01-04T00:00:00.000Z",
            changedFiles: ["src/1.ts", "src/2.ts", "src/3.ts", "src/4.ts", "src/5.ts", "src/6.ts"],
          });
          let cursor: string | undefined;
          do {
            cursor = (
              opened.getGraph({ projectId: project.id, pageSize: 3, ...(cursor ? { cursor } : {}) }) as {
                nextCursor?: string;
              }
            ).nextCursor;
          } while (cursor);
        },
        idx_sessions_updated_later: (opened) =>
          opened.getReport({ language: "zh-TW", period: "month", date: "2026-01-02" }),
        idx_knowledge_conventions: (opened) => opened.getContext(projectRoot),
        idx_void_audit_target: (opened) => opened.getKnowledgePageContext({ projectRoot, slug: "architecture" }),
        idx_projects_status_id: (opened) => opened.listSessionsByCursor({ trackedOnly: true }, { limit: 5 }),
        idx_session_links_pair: (opened) =>
          opened.linkSessions({ sessionId: cited, relatedSessionId: finalized.session.id, linked: false }, "agent"),
        idx_session_links_from_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_session_links_to_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_knowledge_session_active: (opened) => opened.getGraph({ projectId: project.id }),
        idx_evidence_session_live: (opened) => opened.getGraph({ projectId: project.id }),
        idx_knowledge_project_unattached: (opened) => opened.getGraph({ projectId: project.id }),
        idx_sessions_project_voided_walk: (opened) => opened.getGraph({ projectId: project.id }),
        idx_events_session_occurred: (opened) =>
          opened.getReport({ language: "zh-TW", period: "month", date: "2026-01-02" }),
        idx_snapshots_session_captured: (opened) =>
          opened.getReport({ language: "zh-TW", period: "month", date: "2026-01-02" }),
        idx_session_decisions_pending_project: (opened) =>
          opened.getReport({ language: "zh-TW", period: "month", date: "2026-01-02" }),
        idx_sessions_project_completed_walk: (opened) =>
          opened.listSessionsByCursor({ projectId: project.id, trackedOnly: true, voided: "include" }, { limit: 5 }),
        idx_sessions_agent_client_project: (opened) =>
          opened.listSessionsPage({ trackedOnly: true, agentClient: "codex", page: 1, pageSize: 5 }),
        idx_knowledge_candidates_project_status: (opened) =>
          opened.listKnowledgeCandidates({ projectRoot, status: "proposed" }),
        idx_knowledge_candidates_project_status_decided: (opened) =>
          opened.listKnowledgeCandidates({ projectRoot, status: "accepted" }),
        idx_knowledge_candidates_reviewed_by: (opened) =>
          opened.listKnowledgeCandidates({ projectRoot, reviewedBy: "agent" }),
        // A save from a live conversation looks for the Knowledge this Agent read and did not report.
        idx_agent_read_audit_project: (opened) => unreportedKnowledgeSave(opened, "audit"),
        idx_knowledge_feedback_session: (opened) => unreportedKnowledgeSave(opened, "feedback"),
        idx_knowledge_feedback_against: (opened) => opened.searchKnowledge({ projectRoot }),
        idx_knowledge_feedback_person: (opened) => {
          const listed = opened.searchKnowledge({});
          if (listed.outcome !== "knowledge") throw new Error("Expected the list.");
          return opened.updateKnowledge({ projectRoot, knowledgeId: listed.items[0]!.id, confirm: true }, "agent");
        },
        idx_knowledge_project_created_walk: (opened) => opened.getTimeline({ from: "2026-01-01", to: "2026-01-31" }),
        idx_knowledge_feedback_project_occurred_walk: (opened) =>
          opened.getTimeline({ from: "2026-01-01", to: "2026-01-31" }),
        idx_knowledge_project_superseding: (opened) => opened.getTimeline({ from: "2026-01-01", to: "2026-01-31" }),
        // A full-text hit's document names its project by number.
        ux_projects_walk_seq: (opened) => {
          buildProjections(opened);
          return opened.recall({ q: "Inferred" });
        },
        // The search projection walks the Knowledge by this index.
        ux_knowledge_walk_seq: (opened) => rebuildSearch(opened.databaseHandle),
        // File history reads the path tables, by key or by spelling.
        idx_session_paths_key: (opened) => {
          buildProjections(opened);
          return opened.getFileHistory({ projectRoot, paths: ["src/a.ts"] });
        },
        // Keeping what each Knowledge waits for (`projector/knowledge-waiting.ts`).
        idx_path_stats_newest: keepWaiting,
        idx_knowledge_waiting_context: keepWaiting,
        idx_knowledge_waiting_reason: (opened) => {
          buildProjections(opened);
          return opened.getAttention({ projectId: project.id, kind: "knowledge" });
        },
        idx_knowledge_waiting_latest_session: keepWaiting,
        idx_knowledge_waiting_previous_session: keepWaiting,
        // The names a Session lists are looked for among the others' when it is written, by this index when one has a capital.
        idx_session_paths_spelling: (opened) => {
          opened.finalizeSession({
            projectRoot,
            idempotencyKey: `named-indexes-spelling-${Math.random()}`,
            title: "A name with a capital",
            summary: "A Session that lists one.",
            changedFiles: ["src/Named.ts"],
          });
          buildProjections(opened);
        },
        idx_search_raw_chunks_hash: (opened) => {
          opened.finalizeSession({
            projectRoot,
            idempotencyKey: `named-indexes-raw-${Math.random()}`,
            title: "Raw section Session",
            summary: "A Session with a handoff.",
            completedAt: "2026-01-02T00:00:00.000Z",
            handoffContent: "# Archive\nAn archived siphon.",
          });
          buildProjections(opened);
          return opened.recall({ q: "siphon" });
        },
        // A request list seeks its index once per (project, status); a report request's group is looked up by its scope.
        idx_report_synthesis_requests_list: (opened) => opened.listReportSynthesisRequests({ projectId: project.id }),
        // A stale processing request is looked for before every request read.
        idx_report_synthesis_requests_status: (opened) => opened.listReportSynthesisRequests({ status: "pending" }),
        idx_report_synthesis_requests_scope: (opened) =>
          opened.getReportSynthesisState({ period: "day", date: "2026-01-01" }),
        idx_metadata_backfill_requests_scope: (opened) =>
          opened.listMetadataBackfillRequests({ projectId: project.id }),
        // A stale processing request is looked for before every request read.
        idx_metadata_backfill_requests_status: (opened) => opened.listMetadataBackfillRequests({ status: "pending" }),
        idx_report_summaries_created: (opened) => opened.listReportSummaries({}),
        idx_report_summaries_project_created: (opened) => opened.listReportSummaries({ projectId: project.id }),
        idx_report_summary_replacements_group: (opened) => replacesManualText(opened.databaseHandle, "no-summary"),
        idx_report_summaries_request_created: (opened) => opened.listReportSummaries({ requestId: "no-request" }),
        // Every project's Agent reads: the page walks the time index, the total counts through the client index.
        idx_agent_read_audit_created: (opened) => opened.listAgentReads({}),
        idx_agent_read_audit_client_project: (opened) => opened.listAgentReads({}),
        // The candidate backlog counts each Session's Agent reads and checks for stale processing requests first.
        idx_agent_read_audit_records_record: (opened) => opened.listKnowledgeCandidates({}),
        idx_knowledge_candidate_requests_processing: (opened) => opened.listKnowledgeCandidates({}),
        idx_knowledge_candidate_requests_project: (opened) => opened.requestKnowledgeCandidates(projectRoot),
        idx_knowledge_pages_project_slug: (opened) => opened.getContext(projectRoot),
        // The requested pages stand in for the list of the waiting ones while the state of the pages cannot be read.
        idx_knowledge_page_update_requests_project: (opened) => {
          const moveVersion = (by: number) =>
            opened.databaseHandle
              .prepare("UPDATE projection_state SET version = version + ? WHERE name = 'knowledge_page_state'")
              .run(by);
          moveVersion(1);
          opened.getContext(projectRoot);
          moveVersion(-1);
        },
        // A page read shows its waiting requests.
        idx_knowledge_page_update_requests_page: (opened) => opened.listKnowledgePages({ projectRoot }),
        // Each project's pending count leaves out the decisions a person overturned.
        idx_agent_review_items_overturned: (opened) => opened.listAgentReviewPending(),
        idx_agent_review_requests_date: (opened) => opened.listAgentReviewRequests({}),
        // Saving a Session's decisions reads which of its earlier decisions carry a verdict.
        idx_agent_review_requests_open_project: (opened) => unreportedKnowledgeSave(opened, "decisions"),
        idx_session_decisions_agent_reviewed: (opened) => opened.listSessionDecisions({ status: "agent_reviewed" }),
        // The context of a task reads the Knowledge its source Sessions applied, without a replaced item.
        idx_knowledge_feedback_session_occurred: (opened) => opened.getContext(projectRoot, { task: "listed Session" }),
        // Restoring an archived item first looks for an active successor.
        idx_knowledge_supersedes: (opened) => {
          opened.updateKnowledge({ projectRoot, knowledgeId, status: "archived" }, "agent");
          return opened.updateKnowledge({ projectRoot, knowledgeId, status: "active" }, "agent");
        },
        idx_knowledge_audit_knowledge_occurred: (opened) => opened.getKnowledgeHistory({ projectRoot, knowledgeId }),
        // A Session's detail reads each of its parts through the index its Session leads.
        idx_evidence_session_captured: (opened) => opened.getSessionDetail(cited),
        idx_knowledge_session_updated: (opened) => opened.getSessionDetail(cited),
        idx_session_decisions_session_position: (opened) => opened.getSessionDetail(cited),
        idx_session_diagrams_session: (opened) => opened.getSessionDetail(cited),
        idx_session_verification_updates_session: (opened) => opened.getSessionDetail(cited),
        idx_void_audit_session: (opened) => opened.getSessionDetail(cited),
        idx_sessions_walk_place: (opened) => {
          buildProjections(opened);
          return opened.listSessionsPage({ query: "listed" });
        },
        idx_path_stats_rank: (opened) => {
          buildProjections(opened);
          return opened.getHotspots({});
        },
        idx_knowledge_applies_key: (opened) => {
          buildProjections(opened);
          opened.getFileHistory({ projectRoot, paths: ["src/a.ts"] });
        },
        // The state of the Knowledge pages follows the count of a project's Sessions, the pages of a project and the
        // pages that cite a Session.
        idx_sessions_readable: (opened) => followPages(opened),
        idx_knowledge_pages_project_walk: (opened) => followPages(opened),
        idx_knowledge_page_state_seen: (opened) => followPages(opened),
        idx_knowledge_page_sources_session: (opened) => followPages(opened),
        idx_knowledge_page_state_project_saved: (opened) => {
          buildProjections(opened);
          return opened.listKnowledgePagesByCursor({ projectId: project.id });
        },
        idx_knowledge_page_state_saved: (opened) => {
          buildProjections(opened);
          return opened.listKnowledgePagesByCursor();
        },
        // The startup context names the pages that need an update, of one project and of all.
        idx_knowledge_page_state_project_waiting: (opened) => {
          buildProjections(opened);
          return opened.getContext(projectRoot);
        },
        idx_knowledge_page_state_waiting: (opened) => {
          buildProjections(opened);
          return opened.getContext();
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
          // The read prepares a statement that names the index, so a missing index, or a partial one whose condition
          // the statement does not state as a literal (`no query solution`), fails here at prepare.
          const prepared = preparedSql(store.databaseHandle, () => reads[name](store));
          expect(
            prepared.some((sql) => new RegExp(`\\bINDEXED BY ${name}\\b`).test(sql)),
            name,
          ).toBe(true);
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
    const calls = capture(f.db, SESSIONS, () =>
      f.store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: 20 }),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      // One commit's Sessions are few, so sorting them is bounded by the seek; the hint must not walk every Session.
      const facts = planFacts(f.db, call);
      expect(facts.ranges, facts.detail).toContainEqual(
        expect.objectContaining({
          index: "idx_sessions_commit_sha",
          columns: expect.arrayContaining(["commit_sha"]),
        }),
      );
      expect(facts.detail).not.toContain("idx_sessions_completed");
    }
  });

  it("reads the groups of the waiting list and their counts through the named indexes, whatever is stored", () => {
    const { f } = seeded();
    buildProjections(f.store);
    const grouped = ATTENTION_STREAMS.filter(({ kind }) => isGroupedAttentionKind(kind));
    expect(grouped).toHaveLength(6);
    // One column list each; what tells the two apart is what they select.
    const [group, count] = [/ORDER BY 1 DESC, 2 DESC$/, /AS count FROM parts$/];
    const calls = capture(f.db, /\bparts\(p\) AS MATERIALIZED/, () => attentionPage(f.store, {}));
    for (const { index, reason, where } of grouped) {
      const own = calls.filter(({ sql }) => sql.includes(`INDEXED BY ${index}`) && sql.includes(where("")));
      for (const [name, form] of Object.entries({ group, count })) {
        const label = `${index} ${reason} (${name})`;
        const call = own.find(({ sql }) => form.test(sql));
        expect(call, label).toBeDefined();
        const facts = planFacts(f.db, call!);
        expect(facts.detail, label).toMatch(
          new RegExp(`SEARCH \\w+ USING (COVERING )?INDEX ${index} \\([^)]*project(_id)?=\\?`),
        );
        // Only the projects themselves are walked.
        const scans = facts.detail.split("\n").filter((step) => step.startsWith("SCAN"));
        expect(scans, `${label}\n${facts.detail}`).toEqual(["SCAN parts"]);
      }
    }
  });

  it("seek the expected index range with no sort step", () => {
    const { f, big } = seeded();
    checkPlans(f, big);
  });

  it("order a live project page by the index that ends in the id, so the cursor seek and the sort share it", () => {
    const { f, big } = seeded();
    const [call] = capture(f.db, SESSIONS, () =>
      f.store.listSessionsByCursor({ projectId: big.id, trackedOnly: true }, { limit: 20 }),
    );
    expectBoundedPlan(f.db, call!, { index: PROJECT_PAGE, columns: ["project_id", "voided_at"] });
  });
});
