// Two computers that close, open and drop the same items and take in each other's files, then a third that takes in
// both: with the ids of the events the other way round, it answers the same. RT_SEGMENTS and RT_FROM as in random.test.ts.
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImportTake, ProjectDataExport } from "../../../packages/core/src/index.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { cleanup, fileOf, finalize, type Pc } from "../rt-p4-core/world.js";
import { closedItems, pairOf, randomOf } from "./play.js";

const SEGMENTS = Number(process.env.RT_SEGMENTS ?? 30);
const FROM = Number(process.env.RT_FROM ?? 1);
const PER_WORLD = 20;
const STEPS = ["Measure the valve.", "Paint the gate.", "Oil the hinge."];
const DECISIONS = ["Keep it dry.", "Keep it shut."];

let now = 0;
beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

function take(to: Pc, bundle: ProjectDataExport, side: ImportTake): void {
  importChoosing(to.store, { bundle, strategy: "newer-wins" }, side);
  to.store.updateProject(to.projectId, { status: "tracked" });
}
/** The file with the ids of its item events exchanged, the smallest for the largest. */
function swapped(files: readonly ProjectDataExport[]): ProjectDataExport[] {
  const ids = [...new Set(files.flatMap((file) => file.tables.outstanding_item_events.map(({ id }) => String(id))))];
  ids.sort();
  const to = new Map(ids.map((id, index) => [id, ids[ids.length - 1 - index]!]));
  return files.map((file) => ({
    ...file,
    tables: {
      ...file.tables,
      outstanding_item_events: file.tables.outstanding_item_events.map((row) => ({
        ...row,
        id: to.get(String(row.id))!,
      })),
    },
  }));
}
interface World {
  a: Pc;
  b: Pc;
  owner: string;
  closers: string[];
}
function begin(pcs: readonly Pc[], seed: number): World {
  const [a, b] = pcs.map((pc) => ({ ...pc, root: `${pc.root}-x${seed}`, projectId: "" })) as [Pc, Pc];
  a.projectId = a.store.addProject(`Fictional ${seed}`, a.root).id;
  a.store.updateProject(a.projectId, { status: "tracked" });
  const lists = { outcomes: [], scope: [], verification: [] };
  const left = (nextStep: number) => ({ places: [{ place: "The report", nextStep }] });
  const decisions = DECISIONS.map((text, at) => ({ text, origin: "user_requested", ...left(at) }));
  const more = { diagrams: [], changedFiles: [] };
  const workSummary = { ...lists, decisions, nextSteps: STEPS };
  const owner = finalize(a, { ...more, idempotencyKey: `${seed} owner`, workSummary });
  now += 60_000;
  vi.setSystemTime(now);
  const closers = ["one", "two"].map((name) =>
    finalize(a, {
      ...more,
      idempotencyKey: `${seed} ${name}`,
      workSummary: { ...lists, decisions: [], nextSteps: [name] },
    }),
  );
  b.projectId = a.projectId;
  take(b, fileOf(a), "file");
  return { a, b, owner, closers };
}
/** What each place that names a closer says of the project. */
function answers(pc: Pc, { owner, closers }: World): object {
  const items = closedItems(pc);
  const decisions = pc.store.listSessionDecisions({ projectId: pc.projectId, origin: "user_requested", status: "all" });
  if (decisions.outcome !== "session_decisions") throw new Error(decisions.outcome);
  const impact = (id: string) => {
    const told = pc.store.getSessionVoidImpact(id);
    return told.outcome === "session_void_impact" ? told.outstandingItems : told.outcome;
  };
  const said = closers.map((sessionId) => {
    const ids = items.filter(({ status }) => status === "completed").map(({ id }) => id);
    if (ids.length === 0) return undefined;
    const told = pc.store.resolveOutstandingItems({ sessionId, resolvedOutstandingItemIds: ids });
    return told.outcome === "outstanding_items_resolved" ? told.alreadyAppliedIds : told.outcome;
  });
  return {
    items: items.map(({ id, status, closedBy }) => [id, status, closedBy]),
    decisions: decisions.items.map(({ text, followUp }) => [text, followUp]),
    detail: pc.store.getSessionDetail(owner)!.nextStepStatuses,
    impact: closers.map(impact),
    said,
  };
}
/** Whether two writers gave one item one status in one instant, so that an answer could hang on an id. */
const hasTwins = (pc: Pc, projectId: string): boolean =>
  pc.db
    .prepare(
      `SELECT 1 FROM outstanding_item_events WHERE project_id = ? GROUP BY item_id, to_status, created_at
       HAVING COUNT(DISTINCT source || COALESCE(actor_session_id, '')) > 1`,
    )
    .get(projectId) !== undefined;
function act(pc: Pc, { owner, closers }: World, rnd: (n: number) => number): void {
  const rows = pc.db.prepare("SELECT id FROM outstanding_items WHERE project_id = ? ORDER BY id").all(pc.projectId);
  const id = String(rows[rnd(rows.length)]!.id);
  const sessionId = [...closers, owner][rnd(3)]!;
  const list = rnd(3) ? "resolvedOutstandingItemIds" : "supersededOutstandingItemIds";
  const steps = STEPS.filter(() => rnd(3) > 0);
  const lists = { sessionId: owner, idempotencyKey: `list ${now} ${rnd(1e9)}`, mode: "patch" as const };
  const acts = [
    () => pc.store.resolveOutstandingItems({ sessionId, [list]: [id] }),
    () => pc.store.resolveOutstandingItems({ sessionId, [list]: [id] }),
    () => pc.store.updateOutstandingItemStatus(id, (["pending", "completed", "not_needed"] as const)[rnd(3)]!, "web"),
    () => pc.store.updateSessionWorkSummary({ ...lists, workSummary: { nextSteps: steps } }, rnd(2) ? "agent" : "web"),
    () => pc.store.setSessionVoid({ sessionId: closers[rnd(2)]!, voided: rnd(2) === 0, reason: "A test." }),
  ];
  acts[rnd(acts.length)]!();
}

it("answers alike whatever the ids of the events, and as before when a file comes again", () => {
  const wrongs: string[] = [];
  let twins = 0;
  let pcs: Pc[] = [];
  for (let seed = FROM; seed < FROM + SEGMENTS; seed += 1) {
    if ((seed - FROM) % PER_WORLD === 0) {
      for (const { store } of pcs) store.close();
      pcs = [...pairOf(), ...pairOf()];
    }
    const rnd = randomOf(seed * 104_729);
    const world = begin(pcs, seed);
    for (let step = 0; step < 8; step += 1) {
      vi.setSystemTime((now += [0, 0, 1, 60_000][rnd(4)]!));
      const [here, there] = rnd(2) ? [world.a, world.b] : [world.b, world.a];
      if (step % 4 === 3) take(here, fileOf(there), (["local", "file", "undecided"] as const)[rnd(3)]!);
      else for (const pc of rnd(2) ? [here, there] : [here]) act(pc, world, rnd);
    }
    const files = [fileOf(world.a), fileOf(world.b)];
    const side = (["local", "file"] as const)[rnd(2)]!;
    const [one, other] = [files, swapped(files)].map((of, at) => {
      const pc: Pc = { ...pcs[2 + at]!, root: world.a.root, projectId: world.a.projectId };
      take(pc, of[0]!, "file");
      take(pc, of[1]!, side);
      take(pc, of[0]!, "local");
      const first = JSON.stringify(answers(pc, world));
      take(pc, of[1]!, "local");
      if (JSON.stringify(answers(pc, world)) !== first) wrongs.push(`seed ${seed}: another answer after the same file`);
      return first;
    });
    twins += Number(hasTwins(pcs[2]!, world.a.projectId));
    if (one !== other) wrongs.push(`seed ${seed}: ${one} but swapped ${other}`);
  }
  console.log(`${SEGMENTS} exchanges from ${FROM}, ${twins} with two writers in one instant`);
  expect(wrongs.map((text) => text.slice(0, 1500))).toEqual([]);
}, 3_000_000);
