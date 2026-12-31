// A Knowledge node of the work graph says what is wrong with the Session it came from, on the map and on a found path.
import { expect, it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

function rule(f: Fixture, root: string, title: string, sessionId?: string): string {
  const recorded = f.store.recordKnowledge(
    { projectRoot: root, idempotencyKey: title, kind: "gotcha", title, body: `${title} body.`, sessionId },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  return recorded.knowledge.id;
}

function world(options?: { onDisk: boolean }) {
  const f = fixture(options);
  const owner = f.project("one");
  const [sound, failed, voided] = ["sound", "failed", "voided"].map((key, day) =>
    f.finalize(owner, key, { completedAt: at(day), files: ["src/a.ts"] }),
  ) as [string, string, string];
  f.db.prepare(`UPDATE sessions SET verification_json = '{"status":"failed"}' WHERE id = ?`).run(failed);
  const rules = {
    none: rule(f, owner.root, "None"),
    sound: rule(f, owner.root, "Sound", sound),
    failed: rule(f, owner.root, "Failed", failed),
    voided: rule(f, owner.root, "Voided", voided),
  };
  const setVoid = (value: boolean) =>
    f.store.setSessionVoid({ sessionId: voided, voided: value, ...(value ? { reason: "Fictional mistake." } : {}) });
  setVoid(true);
  return { f, owner, rules, voided, setVoid };
}

function onMap({ f, rules }: ReturnType<typeof world>) {
  const graph = f.store.getGraph({});
  if (graph.outcome !== "graph") throw new Error(graph.outcome);
  const states = new Map(graph.nodes.map(({ id, metadata }) => [id, metadata.sourceState]));
  return Object.fromEntries(Object.entries(rules).map(([name, id]) => [name, states.get(`knowledge:${id}`)]));
}

function onPath({ f, owner, rules }: ReturnType<typeof world>) {
  return Object.fromEntries(
    Object.entries(rules).map(([name, id]) => {
      const found = f.store.getGraphPath({ from: `knowledge:${id}`, to: `project:${owner.id}` });
      if (found.outcome !== "graph_path") throw new Error(found.outcome);
      return [name, found.steps[0]?.from.metadata.sourceState];
    }),
  );
}

it("marks a rule whose source is voided or failed its verification, on the map and on a path", () => {
  const w = world();
  const marked = { none: undefined, sound: undefined, failed: "verification_failed", voided: "voided" };
  expect(onMap(w)).toEqual(marked);
  // A path keeps to live Sessions, and a rule of a voided one is under its project.
  expect(onPath(w)).toEqual(marked);
  w.setVoid(false);
  expect(onMap(w).voided).toBeUndefined();
  expect(onPath(w).voided).toBeUndefined();
});

it("marks nothing once the voided source is permanently deleted", () => {
  const w = world({ onDisk: true });
  w.f.store.deleteSession(w.voided);
  expect(onMap(w).voided).toBeUndefined();
});

it("reads the sources of a page in one statement, however many rules it lists", () => {
  const { f, owner, voided, setVoid } = world();
  setVoid(false);
  for (let index = 0; index < 40; index += 1) rule(f, owner.root, `Rule ${index}`, voided);
  setVoid(true);
  const { totals } = withReadProbe(f.db, () => f.store.getGraph({}));
  const reads = [...totals.bySql].filter(([sql]) => sql.includes("AS source_state"));
  expect(reads.map(([, { executions }]) => executions)).toEqual([1]);
});
