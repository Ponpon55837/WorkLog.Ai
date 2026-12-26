// A project whose Knowledge pages need an update for each reason, and the standings a reader may meet the state of the
// pages in: built, behind, never built, with a page passed over, or behind in a store that writes nothing.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { buildProjections } from "./build-projections.js";
import { pageReadToken } from "./knowledge-page-fixture.js";
import { run } from "./projector-toy.js";
import type { Opened } from "./session-paths-world.js";

export const STANDINGS = ["behind", "rebuilding", "skipped", "read-only"] as const;
export type Standing = (typeof STANDINGS)[number];

/** Why the answer is not that of the records. */
export const PENDING_IN: Record<Standing, object> = {
  behind: { state: "pending", projection: "knowledge_page_state", reason: "behind" },
  rebuilding: { state: "pending", projection: "knowledge_page_state", reason: "rebuilding" },
  skipped: { state: "pending", projection: "knowledge_page_state", reason: "skipped" },
  "read-only": { state: "pending", projection: "knowledge_page_state", reason: "behind" },
};

export interface PagesWorld extends Opened {
  readonly root: string;
  readonly projectId: string;
  readonly cited: string;
  finalize(key: string, completedAt: string): string;
}

/** `pitfalls` is requested, `in-progress` has a source voided after its save, `architecture` three Sessions after it. */
export function pagesWorld(opened: Opened): PagesWorld {
  const { store, directory } = opened;
  buildProjections(store);
  const root = join(directory, "orchard");
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, completedAt: string) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary of ${key}.`,
      completedAt,
      changedFiles: [`src/${key}.ts`],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Decision of ${key}`, origin: "agent_autonomous" as const }],
        verification: [],
        nextSteps: [],
      },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const save = (slug: string, sessionId: string) => {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug });
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: `save-${slug}`,
      sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [sessionId] }],
      reviewToken: pageReadToken(store, root, slug),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  };
  const cited = finalize("cited", "2026-01-01T00:00:00.000Z");
  const doubted = finalize("doubted", "2026-01-02T00:00:00.000Z");
  save("architecture", cited);
  for (const day of [3, 4, 5]) finalize(`later-${day}`, `2026-01-0${day}T00:00:00.000Z`);
  save("in-progress", doubted);
  store.setSessionVoid({ sessionId: doubted, voided: true, reason: "Fictional void." });
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "pitfalls" });
  buildProjections(store);
  return { ...opened, root, projectId: project.id, cited, finalize };
}

/** Reads `world` with the state of its pages in one standing, then lets go of what held it there. */
export function inStanding<T>(world: PagesWorld, standing: Standing, read: (store: WorkIntelligenceStore) => T): T {
  const { store, db, directory, projectId } = world;
  const path = join(directory, "w.sqlite");
  const change = () => run(db, "UPDATE sessions SET title = title || '.' WHERE project_id = ?", projectId);
  if (standing === "rebuilding") {
    resetProjection(db, KNOWLEDGE_PAGE_STATE);
    return read(store);
  }
  if (standing === "skipped") {
    run(
      db,
      "INSERT INTO projection_skips VALUES (?, 'knowledge_page', 'x', 'derive_failed', ?)",
      KNOWLEDGE_PAGE_STATE.name,
      projectId,
    );
    return read(store);
  }
  change();
  if (standing === "read-only") {
    const reader = new WorkIntelligenceStore(path, { mode: "read-only", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    try {
      return read(reader);
    } finally {
      reader.close();
    }
  }
  const writer = new DatabaseSync(path);
  writer.exec("BEGIN IMMEDIATE");
  // Other upkeep of a read (stale requests) waits for the write lock.
  db.exec("PRAGMA busy_timeout = 0");
  try {
    return read(store);
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
}
