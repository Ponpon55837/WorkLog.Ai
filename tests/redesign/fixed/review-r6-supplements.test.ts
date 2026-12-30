// Reproduction of the r6 red-team point F5a (review-r6.md, R2 as restated in r6b): supplement slots were counted three
// times. `related.slice(0, relatedWanted)` cut a source's related Sessions before the selector ran, so two rows of one
// neighbour (A → B and B → A) took both slots, or the one slot left after parent B, and the selector then dropped the
// repeat: C was never chosen.
import { builtBeforeReads } from "../../helpers/build-projections.js";
import type { ContextResult } from "../../../packages/core/src/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { fixture } from "../../helpers/repro-fixture.js";
import { everyProject } from "../../helpers/every-project.js";

const targets: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of targets.splice(0)) store.close();
});

/** A → C related and A → B as `relationAB`, plus B → A related, imported into a new database in that link order. */
function importedTriangle(relationAB: "related" | "continues") {
  const f = fixture();
  const owner = f.project("triangle");
  const b = f.finalize(owner, "b", { completedAt: "2026-01-01T00:00:00.000Z", files: [] });
  const c = f.finalize(owner, "c", { completedAt: "2026-01-02T00:00:00.000Z", files: [] });
  const a = f.store.finalizeSession({
    projectRoot: owner.root,
    idempotencyKey: "a",
    title: "Quartz relay alignment task",
    summary: "The quartz relay alignment passed.",
    completedAt: "2026-01-03T00:00:00.000Z",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (a.outcome !== "finalized") throw new Error("Could not finalize a.");
  f.store.linkSessions({ sessionId: a.session.id, relatedSessionId: b, relation: relationAB, linked: true }, "agent");
  f.store.linkSessions({ sessionId: a.session.id, relatedSessionId: c, relation: "related", linked: true }, "agent");
  const bundle = f.store.exportProjectData(everyProject(f.store));
  const ab = bundle.tables.session_links.find((row) => row.related_session_id === b)!;
  const ac = bundle.tables.session_links.find((row) => row.related_session_id === c)!;
  bundle.tables.session_links = [
    { ...ab, id: "r6-link-1" },
    { ...ab, id: "r6-link-2", session_id: b, related_session_id: a.session.id, relation: "related" },
    { ...ac, id: "r6-link-3" },
  ];
  const target = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  targets.push(target);
  target.importProjectData({ bundle });
  for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
  const context = target.getContext(owner.root, { task: "quartz relay alignment" }) as ContextResult;
  return { context, a: a.session.id, b, c };
}

const sessionSupplements = (context: ContextResult) =>
  (context.relevant?.supplements ?? []).filter((item) => item.type === "session").map((item) => item.id);

describe("review r6 F5a: supplement slots go to distinct Sessions", () => {
  // Gate B6 (one source).
  it("review r6 F5a: A → B, B → A and A → C related through the import: A's context lists B and C", () => {
    const { context, b, c } = importedTriangle("related");
    expect(sessionSupplements(context)).toEqual([b, c]);
    expect(context.completeness).toEqual({ state: "complete" });
  });

  // Gate B6 (across sources, r6b).
  it("review r6 F5a: A → B continues, B → A and A → C related through the import: parent B and related C", () => {
    const { context, b, c } = importedTriangle("continues");
    expect(sessionSupplements(context)).toEqual([b, c]);
    expect(context.completeness).toEqual({ state: "complete" });
  });
});
