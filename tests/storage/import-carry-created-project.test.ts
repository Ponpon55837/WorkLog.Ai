import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, type ImportPath, importThrough } from "../helpers/import-paths.js";
import { insertShared } from "../helpers/shared-request.js";
import { buildProjections } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";

/*
 * #659 red team p1b M-m1. The import carries a hash over the file's time spellings only when the state it reads with
 * those spellings back is the file's own state: the holder row's project is one the import creates from a single
 * project of the file, so every row its hash reads came from that project of the file. A Knowledge item's count of
 * later Sessions compares times as text, and its reference point (the Knowledge's creation) is a file row: spelled
 * +08:00 it sorts after a target Session completed later but spelled Z, so a carry would keep the item current.
 */

const ROOT = resolve("/wi-fixture/import-carry-created-project");
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  buildProjections(store);
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

function dropTriggers(db: DatabaseSync, table: string): void {
  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
    .all(table) as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
}

/** A Session completed after the rule (04:00Z), touching its file: the rule has one more later Session. */
function laterWork(store: WorkIntelligenceStore, root: string): void {
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "later",
    title: "Synthetic later work",
    summary: "Synthetic.",
    completedAt: "2026-12-01T06:00:00.000Z",
    changedFiles: ["src/synthetic.ts"],
  });
}

/**
 * The file: a rule created 04:00Z, a Session at 05:00Z that contradicts it, an open review whose rule item is open;
 * with `offset`, both times spelled +08:00 (the same instants). With `sibling`, a second project of the file at the same
 * root spelled with a trailing slash holds the later Session, so the import makes one project of the two.
 */
function file(offset: boolean, sibling = false): { bundle: ProjectDataExport; requestId: string } {
  const { store, db } = open();
  const project = store.addProject("Synthetic", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const rule = store.recordKnowledge({
    projectRoot: ROOT,
    idempotencyKey: "rule",
    kind: "gotcha",
    title: "Synthetic rule",
    body: "Synthetic rule body.",
    appliesTo: ["src/synthetic.ts"],
  }) as { knowledge: { id: string } };
  db.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?").run(
    "2026-12-01T04:00:00.000Z",
    "2026-12-01T04:00:00.000Z",
    rule.knowledge.id,
  );
  const contradiction = store.finalizeSession({
    projectRoot: ROOT,
    idempotencyKey: "contradiction",
    title: "Synthetic contradiction",
    summary: "Synthetic contradiction.",
    completedAt: "2026-12-01T05:00:00.000Z",
    contradictedKnowledgeIds: [rule.knowledge.id],
    changedFiles: ["src/synthetic.ts"],
  }) as { session: { id: string } };
  if (offset) {
    dropTriggers(db, "knowledge");
    dropTriggers(db, "sessions");
    db.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?").run(
      "2026-12-01T12:00:00+08:00",
      "2026-12-01T12:00:00+08:00",
      rule.knowledge.id,
    );
    db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(
      "2026-12-01T13:00:00+08:00",
      contradiction.session.id,
    );
  }
  const review = store.requestAgentReview({ projectRoot: ROOT, idempotencyKey: "review" }) as {
    request: { id: string };
  };
  expect(reviewStates(store, review.request.id)).toEqual(["knowledge: open"]);
  const siblingRoot = resolve("/wi-fixture/import-carry-created-project-sibling");
  let siblingId: string | undefined;
  if (sibling) {
    const other = store.addProject("Synthetic sibling", siblingRoot);
    siblingId = other.id;
    store.updateProject(other.id, { status: "tracked" });
    laterWork(store, siblingRoot);
  }
  const bundle = JSON.parse(JSON.stringify(store.exportProjectData(everyProject(store)))) as ProjectDataExport;
  // Matched by id: the stored root is the platform's canonical spelling, which on Windows is not what `resolve` gives.
  const stored = bundle.tables.projects.find((row) => row.id === project.id)?.root_path;
  for (const row of bundle.tables.projects) if (row.id === siblingId) row.root_path = `${String(stored)}/`;
  return { bundle, requestId: review.request.id };
}

/** The file's open review, held here as by an earlier import: an import does not carry open requests. */
function shareReview(target: WorkIntelligenceStore, bundle: ProjectDataExport, projectId: string): void {
  const db = (target as unknown as { db: DatabaseSync }).db;
  for (const table of ["agent_review_requests", "agent_review_request_items"] as const) {
    insertShared(db, table, bundle.tables[table], { project_id: projectId });
  }
}

function reviewStates(store: WorkIntelligenceStore, requestId: string): string[] | string | undefined {
  const context = store.getAgentReviewContext({ requestId }) as {
    items?: Array<{ itemKind: string; state: string }>;
    outcome?: string;
  };
  return context.items ? context.items.map((item) => `${item.itemKind}: ${item.state}`).sort() : context.outcome;
}

function imported(path: ImportPath, target: WorkIntelligenceStore, bundle: ProjectDataExport): WorkIntelligenceStore {
  expect(importThrough(path, target, bundle).outcome).toBe("project_data_imported");
  for (const { id } of target.listProjects()) target.updateProject(id, { status: "tracked" });
  return target;
}

describe("the import carries a hash only for a project it creates from one project of the file (#659 M-m1)", () => {
  it.each(IMPORT_PATHS.flatMap((path) => [false, true].map((offset) => [path, offset] as const)))(
    "a review item merged into a project with a later Session turns stale (%s, offset %s)",
    (path, offset) => {
      const f = file(offset);
      const { store: target } = open();
      const project = target.addProject("Synthetic", ROOT);
      target.updateProject(project.id, { status: "tracked" });
      laterWork(target, ROOT);
      imported(path, target, f.bundle);
      shareReview(target, f.bundle, project.id);
      // Spelled Z or +08:00, the same instants answer the same.
      expect(reviewStates(target, f.requestId)).toEqual(["knowledge: stale"]);
    },
  );

  it.each(IMPORT_PATHS)("two projects of the file made one: a review item turns stale (%s)", (path) => {
    const f = file(true, true);
    const { store: target } = open();
    imported(path, target, f.bundle);
    expect(target.listProjects()).toHaveLength(1);
    shareReview(target, f.bundle, target.listProjects()[0]!.id);
    expect(reviewStates(target, f.requestId)).toEqual(["knowledge: stale"]);
  });
});
