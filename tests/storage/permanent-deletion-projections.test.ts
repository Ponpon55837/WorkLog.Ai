import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { KnowledgePageDeletionService } from "../../packages/storage/src/knowledge-page-deletion-service.js";
import { ProjectDeletionService } from "../../packages/storage/src/project-deletion-service.js";
import type { ProjectionDefinition } from "../../packages/storage/src/projector/projector.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { SessionDeletionService } from "../../packages/storage/src/session-deletion-service.js";
import { addToyTables, catchUp, PAGES, TITLES, toyRebuilt, toyTables } from "../helpers/projector-product-toy.js";
import { all, run } from "../helpers/projector-toy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const connections: DatabaseSync[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const MARKER = "zzqmarker";

/** Two projects; the first with a voided Session and a Knowledge page that carry the marker, the toys caught up. */
function fixture() {
  const directory = makeTemporaryDirectory("work-intelligence-deletion-projections-");
  directories.push(directory);
  const path = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(path);
  const make = (name: string, key: string, title: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title,
      summary: "Synthetic summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session");
    return { root, projectId: project.id, sessionId: result.session.id };
  };
  const doomed = make("Apiary", "doomed", `Doomed ${MARKER}`);
  const kept = make("Beehive", "kept", "Kept");
  const page = store.requestKnowledgePageUpdate({
    projectRoot: doomed.root,
    slug: "frames",
    title: `Page ${MARKER}`,
    question: "Which frames?",
  });
  if (page.outcome !== "knowledge_page_update_requested") throw new Error(`Expected a page, got ${page.outcome}`);
  store.setSessionVoid({ sessionId: doomed.sessionId, voided: true, reason: "Recorded as a test." });
  store.close();
  const db = openDatabaseConnection(path, { backupDirectory: join(directory, "backups") });
  connections.push(db);
  addToyTables(db);
  catchUp(db, [TITLES, PAGES]);
  expect(JSON.stringify([toyTables(db), all(db, "SELECT * FROM toy_page_titles")])).toContain(MARKER);
  return { db, path, backups: { directory: join(directory, "backups") }, doomed, kept, pageId: page.page.id };
}
type Fixture = ReturnType<typeof fixture>;

const DELETIONS: ReadonlyArray<{
  readonly name: string;
  remove(made: Fixture, projections: readonly ProjectionDefinition[]): void;
  /** The ids that must be in no projection table once it commits. */
  gone(made: Fixture): string[];
}> = [
  {
    name: "Session",
    remove: ({ db, path, backups, doomed }, projections) =>
      void new SessionDeletionService(db, path, backups, {} as never, projections).deleteSession(doomed.sessionId),
    gone: ({ doomed }) => [doomed.sessionId],
  },
  {
    name: "project",
    remove: ({ db, path, backups, doomed }, projections) =>
      void new ProjectDeletionService(db, path, backups, new SearchRepository(db), projections).deleteProject(
        doomed.projectId,
        "Apiary",
      ),
    gone: ({ doomed, pageId }) => [doomed.sessionId, doomed.projectId, pageId],
  },
  {
    name: "page",
    remove: ({ db, pageId }, projections) => {
      const allowed = (id: string) => ({
        allowed: true,
        project: db.prepare("SELECT id, root_path AS rootPath FROM projects WHERE id = ?").get(id),
      });
      new KnowledgePageDeletionService(db, allowed as never, projections).deletePage(pageId);
    },
    gone: ({ pageId }) => [pageId],
  },
];

const projected = (db: DatabaseSync) => JSON.stringify([toyTables(db), all(db, "SELECT * FROM toy_page_titles")]);

describe("permanent deletion and projections", () => {
  it.each(DELETIONS)("$name: nothing of it is left in a projection before any slice runs", ({ remove, gone }) => {
    const made = fixture();
    const { db } = made;
    remove(made, [TITLES, PAGES]);
    for (const id of gone(made)) expect(projected(db)).not.toContain(id);
    expect(toyTables(db)).toEqual(toyRebuilt(db));
    expect(all(db, "SELECT * FROM toy_page_titles")).toEqual(all(db, "SELECT id, title FROM knowledge_pages"));
  });

  it("the marker is nowhere after the project is deleted", () => {
    const made = fixture();
    DELETIONS[1]!.remove(made, [TITLES, PAGES]);
    expect(projected(made.db)).not.toContain(MARKER);
  });

  it("a page deleted earlier and still waiting in the queue leaves with its project", () => {
    const made = fixture();
    run(made.db, "DELETE FROM knowledge_pages WHERE id = ?", made.pageId);
    expect(projected(made.db)).toContain(made.pageId);
    DELETIONS[1]!.remove(made, [TITLES, PAGES]);
    expect(projected(made.db)).not.toContain(MARKER);
  });

  it("a projection stored at a lower version is reset in the same transaction", () => {
    const made = fixture();
    DELETIONS[0]!.remove(made, [{ ...TITLES, version: 2 }]);
    expect(toyTables(made.db)).toEqual({ titles: [], counts: [] });
    expect(all(made.db, "SELECT name FROM projection_state WHERE name = 'toy_titles'")).toEqual([]);
  });

  it("a projection stored at a higher version refuses the deletion whole", () => {
    const made = fixture();
    run(made.db, "UPDATE projection_state SET version = 2 WHERE name = 'toy_titles'");
    const before = [all(made.db, "SELECT id, title FROM sessions ORDER BY id"), projected(made.db)];
    expect(() => DELETIONS[0]!.remove(made, [TITLES])).toThrow(
      expect.objectContaining({ code: "session_delete_failed" }),
    );
    expect([all(made.db, "SELECT id, title FROM sessions ORDER BY id"), projected(made.db)]).toEqual(before);
  });

  it("a projection with no state row is left to its build", () => {
    const made = fixture();
    run(made.db, "DELETE FROM projection_state");
    run(made.db, "DELETE FROM toy_session_titles");
    run(made.db, "DELETE FROM toy_project_counts");
    let derived = 0;
    DELETIONS[0]!.remove(made, [
      {
        ...TITLES,
        derive: (db, owner) => {
          derived += 1;
          return TITLES.derive(db, owner);
        },
      },
    ]);
    expect(derived).toBe(0);
    expect(all(made.db, "SELECT * FROM projection_state")).toEqual([]);
    expect(toyTables(made.db)).toEqual({ titles: [], counts: [] });
  });
});
