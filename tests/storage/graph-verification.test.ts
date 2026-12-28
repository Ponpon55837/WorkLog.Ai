// A Session node of the work graph says its verification by the one definition, on the map and on a found path.
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

const STORED: Array<[string | null, string]> = [
  ['{"status":"passed"}', "passed"],
  ['{"status":"passed","gaps":[]}', "passed"],
  ['{"status":"passed","gaps":["One."]}', "partial"],
  ['{"status":"failed","gaps":["One."]}', "failed"],
  ['{"status":"in_progress"}', "in_progress"],
  ['{"status":"not_run"}', "not_run"],
  ['{"status":"something else"}', "not_supplied"],
  ["{", "not_supplied"],
  [null, "not_supplied"],
];

it("gives each Session node one of the six states", () => {
  const f = fixture();
  const project = f.project("one");
  const ids = STORED.map(([json], i) => {
    const id = f.finalize(project, `k${i}`, { completedAt: `2026-01-02T0${i}:00:00.000Z`, files: ["a.ts"] });
    f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(json, id);
    return id;
  });

  const graph = f.store.getGraph({});
  if (graph.outcome !== "graph") throw new Error(graph.outcome);
  const shown = new Map(graph.nodes.map((node) => [node.sessionId, node.metadata.verification]));
  expect(ids.map((id) => shown.get(id))).toEqual(STORED.map(([, state]) => state));

  for (const [i, id] of ids.entries()) {
    const found = f.store.getGraphPath({ from: `session:${id}`, to: `project:${project.id}` });
    if (found.outcome !== "graph_path") throw new Error(found.outcome);
    const nodes = found.steps.flatMap((step) => [step.from, step.to]);
    expect(nodes.find((node) => node.sessionId === id)?.metadata.verification).toBe(STORED[i]![1]);
  }
});
