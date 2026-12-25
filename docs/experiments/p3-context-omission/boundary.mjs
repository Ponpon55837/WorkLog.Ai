// Where the ranking itself is cut, what an index behind the facts does to n, and what other projects do to it.
import console from "node:console";
import { settle, world } from "./world.mjs";

const omission = (context) => Object.fromEntries((context.omitted ?? []).filter((e) => /^relevant\.(s|k)/.test(e.section)).map(({ section, count, high, approximate, readWith }) => [section, { count, high, approximate, readWith }]));
const say = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

{
  // Over 32 terms: the words past the 32nd are not searched.
  const w = world();
  const { root } = w.addProject("terms");
  for (let i = 0; i < 9; i += 1) w.session(root, `early word0 item ${i}`);
  for (let i = 0; i < 20; i += 1) w.session(root, `late word39 item ${i}`);
  settle(w.store);
  const task = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  const context = w.store.getContext(root, { task });
  say("terms cut at 32 (20 records hold word39)", { shown: context.relevant.sessions.length, ...omission(context), termHitsTruncated: context.relevant.termHitsTruncated, completeness: context.completeness });
  w.close();
}
{
  // More Knowledge with appliesTo than the scan window of 2,000 rows.
  const w = world();
  const { root } = w.addProject("scan");
  w.store.databaseHandle.exec("PRAGMA synchronous = OFF");
  for (let i = 0; i < 2_300; i += 1) w.knowledge(root, `Rule ${i}`, { appliesTo: ["src/gate/**"] });
  settle(w.store);
  const context = w.store.getContext(root, { paths: ["src/gate/open.ts"] });
  say("2,300 path matches, window 2,000", { shown: context.relevant.knowledge.length, recent: context.recentKnowledge.length, ...omission(context), completeness: context.completeness });
  w.close();
}
{
  const w = world();
  const { root } = w.addProject("states");
  const ids = [];
  for (let i = 0; i < 12; i += 1) ids.push(w.session(root, `kestrel sluice ${i}`));
  for (let i = 0; i < 12; i += 1) w.knowledge(root, `kestrel rule ${i}`);
  settle(w.store);
  const ask = () => w.store.getContext(root, { task: "kestrel sluice" });
  const state = (context) => ({ sessions: context.relevant.sessions.length, knowledge: context.relevant.knowledge.length, recentSessions: context.recentSessions.length, ...omission(context), hint: context.relevant.knowledgeHint?.slice(0, 30), completeness: context.completeness });
  say("complete (12 + 12)", state(ask()));
  // Behind: the read cannot catch up. Two matches added, three renamed so that they match no more.
  w.store.searchIndex.catchUp = () => {};
  w.session(root, "kestrel sluice new a");
  w.session(root, "kestrel sluice new b");
  for (const id of ids.slice(0, 3)) {
    const result = w.store.updateSessionTitle({ sessionId: id, title: "Unrelated heron" });
    if (!/updated/.test(result.outcome)) say("title", result);
  }
  say("behind (truth 11 Sessions)", state(ask()));
  w.close();
}
{
  // Behind, and only renames wait: every stored match is counted, though ten of thirty match no more.
  const w = world();
  const { root } = w.addProject("renamed");
  const ids = [];
  for (let i = 0; i < 30; i += 1) ids.push(w.session(root, `kestrel sluice ${i}`));
  settle(w.store);
  w.store.searchIndex.catchUp = () => {};
  for (const id of ids.slice(0, 10)) w.store.updateSessionTitle({ sessionId: id, title: "Unrelated heron" });
  const recall = w.store.recall({ q: "kestrel sluice", projectRoot: root, limit: 5 });
  say("behind, truth 20 matches in all", { shown: recall.hits.length, omitted: recall.omitted, completeness: recall.completeness });
  w.close();
}
{
  // The hint's claim when the only matching word is past the 32nd.
  const w = world();
  const { root } = w.addProject("hint");
  w.knowledge(root, "Rule about zebra crossings", { body: "zebra" });
  settle(w.store);
  const task = `${Array.from({ length: 34 }, (_, i) => `word${i}`).join(" ")} zebra`;
  const context = w.store.getContext(root, { task });
  say("hint when the matching word is the 35th", { hint: context.relevant.knowledgeHint, completeness: context.completeness, termHitsTruncated: context.relevant.termHitsTruncated });
  w.close();
}
{
  // Skipped: a record the index passed over; rebuilding: no rows are read.
  const w = world();
  const { root } = w.addProject("rebuilding");
  for (let i = 0; i < 12; i += 1) w.knowledge(root, `kestrel rule ${i}`);
  const context = w.store.getContext(root, { task: "kestrel" });
  say("rebuilding", { ...omission(context), hint: context.relevant.knowledgeHint ?? null, completeness: context.completeness });
  w.close();
}
{
  // Does an untracked project show through n? Its words change every word's idf, and so the 10% coverage rule.
  const w = world();
  const { root } = w.addProject("mine");
  const secret = w.addProject("secret");
  for (let i = 0; i < 12; i += 1) w.session(root, `kestrel note ${i}`);
  for (let i = 0; i < 12; i += 1) w.session(root, `plain note ${i}`);
  settle(w.store);
  const task = "kestrel sluice lantern";
  const ask = () => { const c = w.store.getContext(root, { task }); return { shown: c.relevant.sessions.length, ...omission(c), termHits: c.relevant.termHits }; };
  say("before the other project has records", ask());
  for (let i = 0; i < 300; i += 1) w.session(secret.root, `kestrel hidden ${i}`);
  w.store.updateProject(secret.id, { status: "paused" });
  settle(w.store);
  say("after 300 records in a paused project", ask());
  const recall = w.store.recall({ q: task, projectRoot: secret.root });
  say("a question to the paused project itself", { outcome: recall.outcome, omitted: recall.omitted ?? null });
  w.close();
}
