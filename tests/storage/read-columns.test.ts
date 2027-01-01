import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A column added to a table reaches no read of Sessions, Knowledge or outstanding items (#659 U1, the projection rule):
// each read names `mapper columns ∪ its key columns`, so a column that is neither adds nothing to its bytes. The probe
// columns are added to the live schema after the store is open, which is what a later migration does to a database.

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const PROBES = { sessions: "zz_probe_sessions", knowledge: "zz_probe_knowledge", outstanding_items: "zz_probe_items" };

/** The names of the columns every row a statement returns carried, per statement text. */
function observeRows(db: DatabaseSync): Map<string, Set<string>> {
  const seen = new Map<string, Set<string>>();
  const note = (sql: string, row: unknown) => {
    if (row === null || typeof row !== "object") return;
    const keys = seen.get(sql) ?? new Set<string>();
    for (const key of Object.keys(row)) keys.add(key);
    seen.set(sql, keys);
  };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const statement = prepare(sql);
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "all")
          return (...parameters: SQLInputValue[]) => {
            const rows = (value as (...args: SQLInputValue[]) => unknown[]).apply(target, parameters);
            for (const row of rows) note(sql, row);
            return rows;
          };
        if (key === "get")
          return (...parameters: SQLInputValue[]) => {
            const row = (value as (...args: SQLInputValue[]) => unknown).apply(target, parameters);
            note(sql, row);
            return row;
          };
        if (key === "iterate")
          return (...parameters: SQLInputValue[]) => {
            const iterator = (value as (...args: SQLInputValue[]) => Iterator<unknown>).apply(target, parameters);
            return {
              next() {
                const step = iterator.next();
                if (!step.done) note(sql, step.value);
                return step;
              },
              return: () => iterator.return?.() ?? { done: true, value: undefined },
              [Symbol.iterator]() {
                return this;
              },
            };
          };
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  };
  return seen;
}

function fixture() {
  const directory = makeTemporaryDirectory("work-intelligence-read-columns-");
  directories.push(directory);
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  stores.push(store);
  const roots: string[] = [];
  const ids: string[] = [];
  for (const name of ["alpha", "beta"]) {
    const root = join(directory, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    roots.push(root);
    ids.push(project.id);
  }
  const sessions: string[] = [];
  roots.forEach((root, projectIndex) => {
    for (let index = 0; index < 3; index += 1) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s-${projectIndex}-${index}`,
        title: `Session ${projectIndex} ${index} needle`,
        summary: `Fictional summary ${index}.`,
        changedFiles: index === 0 ? [] : ["src/index.ts"],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [`Next step ${index}`] },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      sessions.push(result.session.id);
    }
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `k-${projectIndex}`,
        kind: "gotcha",
        title: `Rule ${projectIndex}`,
        body: "Fictional rule body.",
        sessionId: sessions.at(-1),
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  });
  return { store, db: store.databaseHandle, roots, ids, sessions };
}

describe("a column added to a table reaches no read of it", () => {
  it("adds nothing to the rows any read of Sessions, Knowledge or outstanding items returns", () => {
    const f = fixture();
    for (const [table, column] of Object.entries(PROBES))
      f.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT DEFAULT 'probe'`);
    const seen = observeRows(f.db);
    const { store, roots, ids, sessions } = f;
    const first = sessions[0]!;

    // The lists of Sessions: a plain list, a page by number, the text search, a walk by cursor.
    store.listSessions({ trackedOnly: true, limit: 5 });
    store.listSessions({ projectId: ids[0], trackedOnly: true });
    store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: 4 });
    store.listSessionsPage({ trackedOnly: true, query: "needle", page: 1, pageSize: 4 });
    let cursor: string | undefined;
    do {
      const page = store.listSessionsByCursor({ trackedOnly: true }, { limit: 2, cursor });
      if (page.outcome !== "sessions") throw new Error("unexpected refusal");
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor !== undefined);
    store.listSessionsByCursor({ trackedOnly: true, query: "needle" }, { limit: 2 });
    store.listSessionsByCursor({ projectId: ids[1], trackedOnly: true }, { limit: 2 });

    // Single reads of a Session, and the writes that read one first.
    store.getSessionById(first);
    store.getSessionDetail(first);
    store.updateSessionSummary({ sessionId: first, idempotencyKey: "u-1", summary: "A corrected summary." });
    store.updateSessionWorkSummary(
      { sessionId: first, idempotencyKey: "u-2", mode: "patch", workSummary: { scope: ["Fictional scope"] } },
      "agent",
    );
    store.updateSessionVerification(first, { status: "failed", summary: "Fictional failure." }, "agent");
    store.updateSessionMetadata({ sessionId: first, changedFilesMode: "merge", changedFiles: ["src/new.ts"] });
    store.attachEvidence({ sessionId: first, kind: "test", reference: "ci://run/1", summary: "Passed" });
    store.setSessionVoid({ sessionId: sessions[1]!, voided: true, reason: "Fictional mistake." });
    store.setSessionVoid({ sessionId: sessions[1]!, voided: false });

    // The metadata backfill preview, which reads the Sessions that have a gap.
    store.previewMetadataBackfill({ projectRoot: roots[0]! });
    store.previewMetadataBackfillByCursor({});

    // Knowledge: a page by number, by cursor, compact, and the Session's own.
    store.searchKnowledge({ projectRoot: roots[0]! });
    store.searchKnowledge({ query: "rule" });
    store.searchKnowledgeForAgent({ limit: 1 });
    store.searchKnowledgeCompactForAgent({ limit: 1 });

    // Outstanding items: a page by number, one project's, the walk, and the cleanup that reads their Sessions.
    store.listOutstandingItems({});
    store.listOutstandingItems({ projectId: ids[0] });
    store.walkOutstandingItems({ limit: 2 });
    store.walkOutstandingItems({ projectId: ids[1], limit: 2 });
    store.listOutstandingItemIds({});
    const cleanup = store.requestOutstandingCleanup({ projectRoot: roots[0]!, idempotencyKey: "cleanup-1" });
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    store.getOutstandingCleanupContext({ requestId: cleanup.request.id });

    const leaked = [...seen].flatMap(([sql, keys]) =>
      Object.values(PROBES)
        .filter((probe) => keys.has(probe))
        .map((probe) => `${probe}: ${sql.replace(/\s+/g, " ").slice(0, 160)}`),
    );
    expect(leaked).toEqual([]);
    // The probe saw the reads it is about: Sessions, Knowledge and items came back through statements it watched.
    const columnsSeen = new Set([...seen.values()].flatMap((keys) => [...keys]));
    for (const column of ["title", "work_summary_json", "body", "tags_json", "text", "position", "walk_seq"])
      expect(columnsSeen.has(column), column).toBe(true);
  });
});
