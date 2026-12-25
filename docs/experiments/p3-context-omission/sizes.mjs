// Answer sizes of three situations, small and with long records. Usage: WI_REPO=<build> [P3_SPEC=1] node sizes.mjs
import console from "node:console";
import { settle, world } from "./world.mjs";
const out = {};
for (const [name, s, k, repeat, paths] of [["15+12", 15, 12, 0], ["30+12", 30, 12, 0], ["30+12 long", 30, 12, 14], ["30+12 long, paths", 30, 12, 14, ["src/kiln/a.ts"]], ["200+60 long", 200, 60, 14]]) {
  const w = world();
  const { root } = w.addProject("kiln");
  const pad = " with the plain shelf notes kept".repeat(repeat);
  for (let i = 0; i < s; i += 1) w.session(root, `Kiln glaze crawling fix ${i}`, { summary: `Kiln glaze crawling ${i}${pad}.`, changedFiles: ["src/kiln/a.ts"], nextSteps: repeat ? [`Recheck kiln ${i}${pad}`] : [] });
  for (let i = 0; i < k; i += 1) w.knowledge(root, `Bisque dust rule ${i}`, { body: `Dust makes a glaze crawl in the kiln ${i}${pad}.`, appliesTo: i % 2 ? ["src/kiln/**"] : [] });
  settle(w.store);
  const c = w.store.getContext(root, { task: "kiln glaze crawling", ...(paths ? { paths } : {}) });
  out[name] = `${JSON.stringify(c).length} chars, S ${c.relevant.sessions.length} K ${c.relevant.knowledge.length} pending ${c.pendingOutstandingItems.length}, recall ${JSON.stringify(w.store.recall({ q: "kiln glaze crawling", projectRoot: root })).length}`;
  w.close();
}
console.log(JSON.stringify(out, null, 1));
