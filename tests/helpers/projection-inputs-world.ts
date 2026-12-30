// A project with a record of every kind a projection's rule reads (#659), each part filled, so the rule runs all of its
// statements: linked Sessions, Knowledge they report on, and a page that cites Sessions and has an open request.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import type { EntityRef } from "../../packages/storage/src/projector/projector.js";
import { seedSectionedPage } from "./knowledge-page-fixture.js";
import { askPage } from "./page-request-rows.js";
import { all } from "./projector-toy.js";
import { settle, type Opened } from "./session-paths-world.js";

/** Leaves every projection current. Returns their owners, one for each row there is. */
export function seedProjectionInputs({ store, db, directory }: Opened): EntityRef[] {
  const projectRoot = join(directory, "orchard");
  mkdirSync(projectRoot);
  const project = store.addProject("Orchard", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const rule = store.recordKnowledge(
    { projectRoot, idempotencyKey: "rule", kind: "gotcha", title: "Rule", body: "Body.", appliesTo: ["src/pear.ts"] },
    "agent",
  );
  if (rule.outcome !== "knowledge_recorded") throw new Error(rule.outcome);
  const finalize = (key: string, changedFiles: string[], related: string[] = []) => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: key,
      summary: "Synthetic.",
      changedFiles,
      handoffContent: "# Synthetic handoff",
      events: [{ type: "note", summary: "Synthetic event." }],
      verification: { status: "passed" },
      relatedSessionIds: related,
      appliedKnowledgeIds: [rule.knowledge.id],
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const { cited } = seedSectionedPage(store, projectRoot, finalize);
  finalize("later", ["src/pear.ts"], [cited[0]![0]!]);
  const owners = (type: string, table: string) =>
    all<{ id: string }>(db, `SELECT id FROM ${table}`).map(({ id }) => ({ type, id }));
  const pages = owners("knowledge_page", "knowledge_pages");
  for (const { id } of pages) askPage(db, id, "2026-01-01T00:00:00.000Z");
  for (const projection of PROJECTIONS) settle(db, projection);
  return [
    ...pages,
    ...owners("session", "sessions"),
    ...owners("knowledge", "knowledge"),
    ...owners("page_project", "projects"),
  ];
}
