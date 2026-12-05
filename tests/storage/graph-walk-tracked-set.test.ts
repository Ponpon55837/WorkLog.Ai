import { describe, expect, it } from "vitest";
import type { GraphQueryResult } from "../../packages/core/src/index.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { capture } from "../helpers/query-plan.js";
import { at, copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";

type World = {
  f: Fixture;
  /** Projects with out-of-scope Knowledge, in ID order; the first is ignored when `late`. */
  owners: Array<{ id: string; name: string }>;
  /** Knowledge node ID to its project ID. */
  projectOf: Map<string, string>;
};

/** `count` projects, each with `items[i]` active Knowledge citing a Session of a paused project (1.4-1.6 imports). */
function world(items: number[], options: { late?: boolean; onDisk?: boolean } = {}): World {
  const f = fixture({ onDisk: options.onDisk ?? false });
  const made = items.map((_, index) => ({ ...f.project(`owner-${index}`), name: `Repro owner-${index}` }));
  const elsewhere = f.project("elsewhere");
  const elsewhereSession = f.finalize(elsewhere, "e-0", { completedAt: at(1), files: [] });
  f.store.updateProject(elsewhere.id, { status: "paused" });
  const recorded = f.store.recordKnowledge({
    projectRoot: made[0]!.root,
    idempotencyKey: "template",
    kind: "gotcha",
    title: "template",
    body: "Elsewhere.",
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const template = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<
    string,
    unknown
  >;
  f.db.prepare("DELETE FROM knowledge WHERE id = ?").run(recorded.knowledge.id);
  const add = copyRows(f.db, "knowledge", template);
  const owners = [...made].sort((a, b) => (a.id < b.id ? -1 : 1));
  const projectOf = new Map<string, string>();
  for (const [place, owner] of owners.entries())
    for (let index = 0; index < items[place]!; index += 1) {
      const id = `k-${place}-${index}`;
      add({
        id,
        idempotency_key: id,
        project_id: owner.id,
        session_id: elsewhereSession,
        updated_at: at(3, index % 3),
      });
      projectOf.set(`knowledge:${id}`, owner.id);
    }
  if (options.late) f.store.updateProject(owners[0]!.id, { status: "ignored" });
  return { f, owners, projectOf };
}

function graphPage(result: GraphQueryResult) {
  if (result.outcome !== "graph") throw new Error(`Got ${result.outcome}.`);
  return result;
}

const knowledgeIds = (page: { nodes: Array<{ id: string; kind: string }> }) =>
  page.nodes.filter((node) => node.kind === "knowledge").map((node) => node.id);

/** Walks every project page by page, calling `between` after each page; returns the Knowledge listed, in order. */
function walkAll(
  { f }: World,
  pageSize: number,
  between: (listed: string[]) => void = () => {},
): { seen: string[]; refused?: string } {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 500; page += 1) {
    const result = f.store.getGraph({ pageSize, maxEdges: 2, ...(cursor ? { cursor } : {}) });
    if (result.outcome === "invalid_cursor") return { seen, refused: result.reason };
    const page = graphPage(result);
    const listed = knowledgeIds(page);
    seen.push(...listed);
    if (!page.nextCursor) return { seen };
    cursor = page.nextCursor;
    between(listed);
  }
  throw new Error("The walk did not end.");
}

/** The Knowledge of `stable` projects the walk missed, and how many of them it listed twice. */
function gaps({ projectOf }: World, seen: string[], stable: ReadonlySet<string>) {
  const expected = [...projectOf].filter(([, owner]) => stable.has(owner)).map(([id]) => id);
  const stableSeen = seen.filter((id) => stable.has(projectOf.get(id) ?? ""));
  return {
    missed: expected.filter((id) => !seen.includes(id)),
    repeated: stableSeen.length - new Set(stableSeen).size,
  };
}

describe("out-of-scope Knowledge while the tracked set changes between pages (graph red team round 6, M1)", () => {
  it("lists every item of the projects still tracked once when an earlier project is paused", () => {
    const w = world([4, 4, 4]);
    const [first, second] = w.owners;
    let paused = false;
    const { seen } = walkAll(w, 3, (listed) => {
      if (!paused && listed.length > 0 && w.projectOf.get(listed.at(-1)!) === second!.id) {
        paused = true;
        w.f.store.updateProject(first!.id, { status: "paused" });
      }
    });
    expect(paused).toBe(true);
    expect(gaps(w, seen, new Set(w.owners.slice(1).map((owner) => owner.id)))).toEqual({ missed: [], repeated: 0 });
  });

  it("lists every item once when a project that sorts first starts being tracked", () => {
    const w = world([4, 4, 4, 4], { late: true });
    const [late, , second] = w.owners;
    let tracked = false;
    const { seen } = walkAll(w, 3, (listed) => {
      if (!tracked && listed.length > 0 && w.projectOf.get(listed.at(-1)!) === second!.id) {
        tracked = true;
        w.f.store.updateProject(late!.id, { status: "tracked" });
      }
    });
    expect(tracked).toBe(true);
    expect(gaps(w, seen, new Set(w.owners.slice(1).map((owner) => owner.id)))).toEqual({ missed: [], repeated: 0 });
  });

  it("refuses the cursor with anchor_deleted once the project of its row is deleted", () => {
    const w = world([4, 4, 4], { onDisk: true });
    const [, second] = w.owners;
    let deleted = false;
    const { refused } = walkAll(w, 3, (listed) => {
      if (!deleted && listed.length > 0 && w.projectOf.get(listed.at(-1)!) === second!.id) {
        deleted = true;
        expect(w.f.store.deleteProject(second!.id, second!.name).outcome).toBe("project_deleted");
      }
    });
    expect(deleted).toBe(true);
    expect(refused).toBe("anchor_deleted");
  });

  it("lists every item once when an earlier project is deleted", () => {
    const w = world([4, 4, 4], { onDisk: true });
    const [first, second] = w.owners;
    let deleted = false;
    const { seen, refused } = walkAll(w, 3, (listed) => {
      if (!deleted && listed.length > 0 && w.projectOf.get(listed.at(-1)!) === second!.id) {
        deleted = true;
        w.f.store.deleteProject(first!.id, first!.name);
      }
    });
    expect([deleted, refused]).toEqual([true, undefined]);
    expect(gaps(w, seen, new Set(w.owners.slice(1).map((owner) => owner.id)))).toEqual({ missed: [], repeated: 0 });
  });

  it("starts the page after a project boundary at the next project's first row", () => {
    const w = world([4, 4, 4]);
    // Three project nodes and the first project's four items fill a page of 7; the next row starts another project.
    const first = graphPage(w.f.store.getGraph({ pageSize: 7, maxEdges: 20 }));
    expect(knowledgeIds(first).map((id) => w.projectOf.get(id))).toEqual(Array(4).fill(w.owners[0]!.id));
    const reads = capture(w.f.db, /FROM knowledge k/, () => {
      const next = graphPage(w.f.store.getGraph({ pageSize: 7, maxEdges: 20, cursor: first.nextCursor! }));
      expect(knowledgeIds(next).map((id) => w.projectOf.get(id))).toEqual([
        ...Array(4).fill(w.owners[1]!.id),
        w.owners[2]!.id,
      ]);
    });
    expect(reads.filter((call) => /NOT EXISTS/.test(call.sql)).map((call) => call.parameters[0])).toEqual([
      w.owners[1]!.id,
      w.owners[2]!.id,
    ]);
    expect(reads.filter((call) => /ux_knowledge_walk_seq/.test(call.sql))).toHaveLength(1);
  });

  it("reads no anchor row in a one-project scope", () => {
    const w = world([9]);
    const options = { projectId: w.owners[0]!.id, pageSize: 4, maxEdges: 20 };
    const first = graphPage(w.f.store.getGraph(options));
    const reads = capture(w.f.db, /ux_knowledge_walk_seq/, () => {
      graphPage(w.f.store.getGraph({ ...options, cursor: first.nextCursor! }));
    });
    expect(reads).toEqual([]);
  });

  for (const change of ["pause", "track", "delete", "mixed"] as const)
    it(`lists each item of the projects tracked for the whole walk once under random changes between pages (${change})`, () => {
      const report: string[] = [];
      const refusals: string[] = [];
      for (let seed = 1; seed <= 4; seed += 1) {
        const random = mulberry32(seed * 104_729 + change.length);
        const pick = (n: number) => Math.floor(random() * n);
        const counts = Array.from({ length: 4 + pick(4) }, () => pick(10));
        for (const pageSize of [3, 4, 7]) {
          const w = world(counts, { late: true, onDisk: change === "delete" || change === "mixed" });
          const stable = new Set(w.owners.slice(1).map((owner) => owner.id));
          let deleted = false;
          const { seen, refused } = walkAll(w, pageSize, () => {
            if (pick(2) === 0) return;
            const live = w.owners.slice(1).filter((owner) => stable.has(owner.id));
            const owner = live[pick(live.length)];
            const kind = change === "mixed" ? (["pause", "track", "delete", "write"] as const)[pick(4)] : change;
            if (kind === "pause" && owner) {
              w.f.store.updateProject(owner.id, { status: "paused" });
              stable.delete(owner.id);
            }
            if (kind === "track") w.f.store.updateProject(w.owners[0]!.id, { status: pick(2) ? "tracked" : "ignored" });
            if (kind === "write" && owner)
              w.f.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(at(400, pick(24)), owner.id);
            if (kind === "delete" && owner && !deleted) {
              deleted = true;
              w.f.store.deleteProject(owner.id, owner.name);
              stable.delete(owner.id);
            }
          });
          const { missed, repeated } = gaps(w, seen, stable);
          if (refused !== undefined) refusals.push(refused);
          if (refused !== undefined && !(deleted && refused === "anchor_deleted"))
            report.push(`${change} seed ${seed} pageSize ${pageSize}: refused ${refused}`);
          else if (refused === undefined && (missed.length > 0 || repeated > 0))
            report.push(`${change} seed ${seed} pageSize ${pageSize}: ${missed.length} missed, ${repeated} repeated`);
        }
      }
      expect(report).toEqual([]);
      if (change === "delete") expect(refusals.length).toBeGreaterThan(0);
    }, 60_000);
});

describe("project nodes across pages (graph red team round 6, L1)", () => {
  it("lists every tracked project node when writes between pages change the newest-updated order", () => {
    const f = fixture();
    const projects = Array.from({ length: 9 }, (_, index) => f.project(`empty-${index}`));
    const touch = f.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?");
    for (const pageSize of [3, 4, 5]) {
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 50; page += 1) {
        const result = graphPage(f.store.getGraph({ pageSize, ...(cursor ? { cursor } : {}) }));
        for (const node of result.nodes) if (node.kind === "project") seen.add(node.id);
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
        // The oldest-updated project not yet listed moves to the head of the newest-updated list.
        const waiting = projects.filter((project) => !seen.has(`project:${project.id}`));
        if (waiting.length > 0) touch.run(at(500 + page, pageSize), waiting.at(-1)!.id);
      }
      expect(projects.filter((project) => !seen.has(`project:${project.id}`))).toEqual([]);
    }
  });
});
