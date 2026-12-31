import { describe, expect, it } from "vitest";
import type { Completeness, KnowledgeCandidateListInput } from "../../packages/core/src/index.js";
import { capture, expectBoundedPlan } from "../helpers/query-plan.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows, fixture, seedKnowledge, type Fixture } from "../helpers/repro-fixture.js";

type Seed = { status: "proposed" | "accepted" | "rejected"; reviewedBy?: "user" | "agent" };

/** One real candidate per project as the template; the rest are copies that differ in id, times and status. */
function seeded(perProject: number, pattern: (index: number) => Seed, projects = 2) {
  const f = fixture();
  const owners: Array<{ id: string; root: string }> = [];
  const { owner } = seedKnowledge(f, 0, false);
  owners.push(owner);
  for (let index = 1; index < projects; index += 1) {
    const other = f.project(`other-${index}`);
    f.finalize(other, `other-${index}-0`, { completedAt: "2026-01-10T00:00:00.000Z", files: ["src/seed.ts"] });
    owners.push(other);
  }
  const ids = new Map<string, string[]>();
  for (const [projectIndex, project] of owners.entries()) {
    const request = f.store.requestKnowledgeCandidates(project.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
    const submitted = f.store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        {
          sourceSessionId: request.request.sourceSessionIds![0]!,
          kind: "gotcha",
          title: `Template ${projectIndex}`,
          body: "Template body.",
          rationale: "Template.",
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
    const template = f.db
      .prepare("SELECT * FROM knowledge_candidates WHERE id = ?")
      .get(submitted.candidates[0]!.id) as Record<string, unknown>;
    f.db.prepare("DELETE FROM knowledge_candidates WHERE id = ?").run(template.id as string);
    const add = copyRows(f.db, "knowledge_candidates", template);
    const projectIds: string[] = [];
    f.db.exec("BEGIN");
    for (let index = 0; index < perProject; index += 1) {
      const seed = pattern(index);
      // Pairs share a creation time and interleave across projects, so the ID tie-break and the merge both decide.
      const created = new Date(Date.UTC(2026, 1, 1) + Math.floor(index / 2) * 2000 + projectIndex * 1000).toISOString();
      const decided = new Date(Date.UTC(2026, 2, 1) + Math.floor(index / 2) * 2000 + projectIndex * 1000).toISOString();
      const id = `c${projectIndex}-${String(index).padStart(5, "0")}`;
      add({
        id,
        title: `Candidate ${id}`,
        created_at: created,
        status: seed.status,
        decided_at: seed.status === "proposed" ? null : decided,
        reviewed_by: seed.status === "proposed" ? null : (seed.reviewedBy ?? "user"),
      });
      projectIds.push(id);
    }
    f.db.exec("COMMIT");
    ids.set(project.id, projectIds);
  }
  return { f, owners, ids };
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function walk(f: Fixture, input: KnowledgeCandidateListInput) {
  const ids: string[] = [];
  // The exact total comes with the first page only; a cursor call answers with its list.
  const totals: Array<number | undefined> = [];
  const sizes: number[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.listKnowledgeCandidates({ ...input, cursor });
    if (page.outcome !== "knowledge_candidates") throw new Error(`Expected candidates: ${page.outcome}`);
    // The first page also carries the open requests, those elsewhere and the backlog; a cursor call answers with its list alone.
    expect(Object.keys(page).sort()).toEqual(
      cursor
        ? ["completeness", "items", "outcome"]
        : ["backlog", "completeness", "elsewhereRequests", "items", "openRequests", "outcome", "total"],
    );
    ids.push(...page.items.map((item) => item.id));
    totals.push(page.total);
    sizes.push(page.items.length);
    cursor = nextOf(page.completeness);
  } while (cursor);
  return { ids, totals, sizes };
}

describe("candidate list cursors (knowledgeCandidates.byCreated, knowledgeCandidates.byDecided)", () => {
  it("walks every pending candidate of every tracked project once, newest first, with the exact total on each page", () => {
    const { f, ids } = seeded(260, () => ({ status: "proposed" }));
    const all = [...ids.values()].flat();
    const listed = walk(f, { limit: 200 });
    expect(new Set(listed.ids)).toEqual(new Set(all));
    expect(listed.ids).toHaveLength(520);
    expect(listed.sizes).toEqual([200, 200, 120]);
    expect(listed.totals).toEqual([520, undefined, undefined]);
    // Newest first across projects; inside one creation time the larger ID comes first.
    const order = f.db
      .prepare("SELECT id FROM knowledge_candidates WHERE status = 'proposed' ORDER BY created_at DESC, id DESC")
      .all()
      .map((row) => (row as { id: string }).id);
    expect(listed.ids).toEqual(order);
  });

  it("lists one project, decided statuses by decision time, and the Agent-reviewed list, each with its total", () => {
    const pattern = (index: number): Seed =>
      index % 3 === 0
        ? { status: "proposed" }
        : index % 3 === 1
          ? { status: "accepted", reviewedBy: index % 2 === 0 ? "agent" : "user" }
          : { status: "rejected", reviewedBy: "agent" };
    const { f, owners, ids } = seeded(90, pattern);
    const root = owners[0]!.root;
    const own = ids.get(owners[0]!.id)!;
    const pick = (keep: (seed: Seed) => boolean) =>
      own.filter((_, index) => keep(pattern(index))).sort((a, b) => (a < b ? 1 : -1));
    const accepted = walk(f, { projectRoot: root, status: "accepted", limit: 7 });
    expect(accepted.ids).toEqual(pick((seed) => seed.status === "accepted"));
    expect(accepted.totals).toEqual([30, undefined, undefined, undefined, undefined]);
    const agent = walk(f, { projectRoot: root, reviewedBy: "agent", limit: 7 });
    expect(agent.ids).toEqual(pick((seed) => seed.reviewedBy === "agent"));
    expect(agent.totals[0]).toBe(agent.ids.length);
    expect(new Set(agent.totals.slice(1))).toEqual(new Set([undefined]));
    const pending = walk(f, { projectRoot: root, limit: 50 });
    expect(pending.totals[0]).toBe(30);
  });

  it("refuses a cursor of another list, another project or another status", () => {
    const { f, owners } = seeded(30, (index) => ({ status: index % 2 ? "accepted" : "proposed" }));
    const first = f.store.listKnowledgeCandidates({ projectRoot: owners[0]!.root, limit: 5 });
    if (first.outcome !== "knowledge_candidates") throw new Error("Expected candidates.");
    const cursor = nextOf(first.completeness);
    expect(cursor).toBeDefined();
    for (const other of [
      { projectRoot: owners[1]!.root },
      { projectRoot: owners[0]!.root, status: "accepted" as const },
      { projectRoot: owners[0]!.root, reviewedBy: "agent" as const },
      {},
    ]) {
      expect(f.store.listKnowledgeCandidates({ ...other, cursor })).toMatchObject({ outcome: "invalid_cursor" });
    }
  });

  it("reads each project's page and its total through the list's index, without sorting", () => {
    const { f, owners } = seeded(300, (index) =>
      index % 2 ? { status: "accepted", reviewedBy: index % 4 === 1 ? "agent" : "user" } : { status: "proposed" },
    );
    const calls = capture(f.db, /FROM knowledge_candidates c\b/, () => {
      for (const input of [{}, { status: "accepted" as const }, { reviewedBy: "agent" as const }]) {
        const first = f.store.listKnowledgeCandidates({ projectRoot: owners[0]!.root, limit: 20, ...input });
        if (first.outcome !== "knowledge_candidates") throw new Error("Expected candidates.");
        f.store.listKnowledgeCandidates({ limit: 20, ...input, cursor: undefined });
      }
    });
    const pages = calls.filter((call) => !/COUNT\(\*\)/.test(call.sql));
    const counts = calls.filter((call) => /COUNT\(\*\)/.test(call.sql));
    expect(pages.length).toBeGreaterThanOrEqual(9);
    for (const call of pages) {
      const index = /^idx_knowledge_candidates_(project_status|project_status_decided|reviewed_by)$/;
      expectBoundedPlan(f.db, call, { index, columns: ["project_id"] });
    }
    for (const call of counts.filter((entry) => !entry.sql.includes("reviewed_by"))) {
      // Either (project_id, status, ...) index answers a decided total alone; a proposed one also asks for its source.
      const index = /^idx_knowledge_candidates_project_status(_decided)?$/;
      const facts = expectBoundedPlan(f.db, call, { index, columns: ["project_id", "status"] });
      const decided = call.sql.includes("project_status_decided");
      expect(facts.detail, call.sql).toMatch(
        decided ? /COVERING INDEX idx_knowledge_candidates_project_status_decided/ : /SEARCH source USING/,
      );
    }
  });

  it.each(IMPORT_PATHS)(
    "gives an imported decided candidate without a decision time its creation time (%s path)",
    (path) => {
      const { f, owners } = seeded(3, (index) => ({ status: index === 0 ? "rejected" : "proposed" }), 1);
      const bundle = f.store.exportProjectData({ projectIds: [owners[0]!.id] });
      for (const row of bundle.tables.knowledge_candidates) if (row.status === "rejected") row.decided_at = null;
      const target = new WorkIntelligenceStore(":memory:");
      try {
        importThrough(path, target, bundle);
        for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
        const rejected = target.listKnowledgeCandidates({ status: "rejected" });
        if (rejected.outcome !== "knowledge_candidates") throw new Error("Expected candidates.");
        expect(rejected.items).toHaveLength(1);
        expect(rejected.items[0]!.decidedAt).toBe(rejected.items[0]!.createdAt);
      } finally {
        target.close();
      }
    },
  );
});
