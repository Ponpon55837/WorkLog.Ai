// What an Agent's write costs as the history it is judged by grows. RT_COST=1 prints the medians in milliseconds.
import { afterAll, describe, it } from "vitest";
import { cleanup, first, type Pc } from "../rt-p4-core/world.js";

afterAll(cleanup);
const RUNS = 15;
function median(write: () => void): number {
  const times = Array.from({ length: RUNS }, () => {
    const from = performance.now();
    write();
    return performance.now() - from;
  });
  times.sort((left, right) => left - right);
  return Number(times[Math.floor(RUNS / 2)]!.toFixed(2));
}
const idOf = (pc: Pc, table: string, where = "1") =>
  String(pc.db.prepare(`SELECT id FROM ${table} WHERE ${where}`).get()!.id);
let written = 0;
const fresh = (text: string) => `${text} ${(written += 1)}`;

describe.runIf(process.env.RT_COST)("cost", () => {
  it.each([
    [10, 200],
    [1000, 200],
    [10, 10_000],
    [1000, 10_000],
  ])("a Knowledge item with %i rows of history, a body of %i", (rows, width) => {
    const pc = first();
    const knowledgeId = idOf(pc, "knowledge");
    const write = (actor: "agent" | "user") => () =>
      void pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId, body: fresh("b".repeat(width)) }, actor);
    for (let row = 0; row < rows; row += 1) write("agent")();
    console.log(`knowledge ${rows} × ${width}: agent ${median(write("agent"))}, person ${median(write("user"))}`);
  });

  it.each([5, 50, 500])("a page with %i versions", (versions) => {
    const pc = first();
    const sourceSessionIds = [idOf(pc, "sessions")];
    const old = Array.from({ length: 10 }, (_, at) => ({
      heading: `Part ${at}`,
      content: "c".repeat(2000),
      sourceSessionIds,
    }));
    const save = (sections: typeof old) =>
      void pc.store.saveKnowledgePage({
        projectRoot: pc.root,
        slug: "valves",
        idempotencyKey: fresh("save"),
        sections,
      });
    const last = () => [...old, { heading: "Last", content: fresh("text"), sourceSessionIds }];
    for (let version = 0; version < versions; version += 1) save(last());
    const changes = median(() => save(last()));
    const from = performance.now();
    save(last().slice(1));
    console.log(`page ${versions}: ${changes}, without its oldest part ${(performance.now() - from).toFixed(2)}`);
  });
});
