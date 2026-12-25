// Can the tool an omission names hand back what was left out? 60 Sessions and 40 Knowledge that share words with a task.
import console from "node:console";
import { settle, world } from "./world.mjs";

const w = world();
const { root } = w.addProject("reach");
const task = "kiln glaze crawling after a humid night";
const ids = { session: [], knowledge: [] };
for (let i = 0; i < 60; i += 1) ids.session.push(w.session(root, `Kiln glaze crawling after humid night ${i}`));
for (let i = 0; i < 40; i += 1) ids.knowledge.push(w.knowledge(root, `Glaze crawling rule ${i}`));
settle(w.store);
const context = w.store.getContext(root, { task });
const count = (hits, type) => hits.filter((hit) => hit.type === type).length;
const pages = (q) => {
  let cursor;
  const seen = new Set();
  let match;
  do {
    const page = w.store.searchKnowledgeForAgent({ projectRoot: root, ...(q ? { q } : {}), limit: 100, ...(cursor ? { cursor } : {}) });
    match ??= page.match;
    for (const item of page.items) seen.add(item.id);
    cursor = page.completeness.nextCursor;
  } while (cursor);
  return { match, reached: ids.knowledge.filter((id) => seen.has(id)).length };
};
console.log(JSON.stringify({
  shownKnowledge: context.relevant.knowledge.length,
  omitted: context.omitted?.filter((e) => e.section.startsWith("relevant.")).map(({ section, count: n, readWith }) => ({ section, n, readWith })),
  "work_search_knowledge(q = task), all pages": pages(task),
  "work_search_knowledge(no q), all pages": pages(),
  "work_recall limit 30": (({ hits }) => [count(hits, "session"), count(hits, "knowledge")])(w.store.recall({ q: task, projectRoot: root, limit: 30 })),
  "work_recall limit 30, types knowledge": (({ hits, omitted }) => [count(hits, "session"), count(hits, "knowledge"), omitted ?? null])(w.store.recall({ q: task, projectRoot: root, limit: 30, types: ["knowledge"] })),
}, null, 1));
w.close();
