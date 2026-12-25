// The two reported cases, the mirrored one, and whether the named read-with tools can reach what was left out.
import console from "node:console";
import { brief, settle, world } from "./world.mjs";

const TASK = "kiln glaze crawling";
function seed(sessions, knowledge, { strongKnowledge = false } = {}) {
  const w = world({ file: true });
  const { root } = w.addProject("kiln");
  const ids = { s: [], k: [] };
  for (let i = 0; i < sessions; i += 1)
    ids.s.push(
      w.session(root, strongKnowledge ? `Studio day ${i}` : `Kiln glaze crawling fix ${i}`, {
        summary: strongKnowledge ? `Cleaned shelves, moved a kiln vent ${i}.` : `Kiln glaze crawling again, batch ${i}.`,
      }),
    );
  for (let i = 0; i < knowledge; i += 1)
    ids.k.push(
      w.knowledge(root, strongKnowledge ? `Kiln glaze crawling rule ${i}` : `Bisque dust rule ${i}`, {
        body: strongKnowledge ? "Kiln glaze crawling comes from dust." : `Dust makes a glaze crawl in the kiln, case ${i}.`,
      }),
    );
  settle(w.store);
  return { ...w, root, ids };
}
for (const [label, s, k, options] of [
  ["15 Sessions + 12 Knowledge", 15, 12],
  ["30 Sessions + 12 Knowledge", 30, 12],
  ["mirror: 12 Sessions under 30 stronger Knowledge", 12, 30, { strongKnowledge: true }],
]) {
  const w = seed(s, k, options);
  const context = w.store.getContext(w.root, { task: TASK });
  console.log(`\n## ${label}`);
  console.log(JSON.stringify(brief(context), null, 1), context.completeness);
  const recall = w.store.recall({ q: TASK, projectRoot: w.root, limit: 30 });
  const count = (type) => recall.hits.filter((hit) => hit.type === type).length;
  console.log("work_recall limit 30 reaches", { sessions: count("session"), knowledge: count("knowledge") }, Object.keys(recall));
  const search = w.store.searchForAgent(TASK, w.root);
  console.log("work_search reaches", search.hits.length, Object.keys(search));
  const list = w.store.searchKnowledgeForAgent({ projectRoot: w.root, q: TASK, limit: 100 });
  console.log("work_search_knowledge(q = task)", { match: list.match, items: list.items.length, relaxed: list.relaxedMatches?.length ?? 0, state: list.completeness });
  w.close();
}
