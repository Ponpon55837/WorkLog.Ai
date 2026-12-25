// Fixed cases, one per rule. Usage: WI_REPO=<build> node cases.mjs; exits 1 and names each rule that does not hold.
import console from "node:console";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { settle, world } from "./world.mjs";

const failed = [];
const holds = (name, value) => {
  if (!value) failed.push(name);
};
const TASK = "kiln glaze crawling";
const of = (answer, section) => answer.omitted?.find((entry) => entry.section === section);
const seed = (sessions, knowledge, { weakSessions = false, long = 0 } = {}) => {
  const w = world();
  const { root } = w.addProject("kiln");
  const pad = " and the plain shelf notes".repeat(long);
  for (let i = 0; i < sessions; i += 1)
    w.session(root, weakSessions ? `Studio day ${i}` : `Kiln glaze crawling ${i}`, { summary: weakSessions ? `A kiln vent moved ${i}${pad}.` : `Kiln glaze crawling again ${i}${pad}.`, decisions: long ? [`Choice ${i}${pad}`] : [] });
  for (let i = 0; i < knowledge; i += 1) w.knowledge(root, weakSessions ? `Kiln glaze crawling rule ${i}` : `Dust rule ${i}`, { body: `${weakSessions ? "Kiln glaze crawling" : "Glaze crawls in a kiln"} ${i}${pad}` });
  settle(w.store);
  return { ...w, root };
};
const visible = (context, type) => {
  const relevant = type === "session" ? context.relevant.sessions : context.relevant.knowledge;
  const recent = type === "session" ? context.recentSessions : context.recentKnowledge;
  return new Set([...relevant, ...recent].map(({ id }) => id)).size;
};
for (const [name, s, k, options] of [["15 + 12", 15, 12], ["30 + 12", 30, 12], ["long 30 + 12", 30, 12, { long: 12 }], ["12 under 30", 12, 30, { weakSessions: true }]]) {
  const w = seed(s, k, options);
  const context = w.store.getContext(w.root, { task: TASK });
  holds(`${name}: Sessions shown or counted`, visible(context, "session") + (of(context, "relevant.sessions")?.count ?? 0) === s);
  holds(`${name}: Knowledge shown or counted`, visible(context, "knowledge") + (of(context, "relevant.knowledge")?.count ?? 0) === k);
  holds(`${name}: neither list empty`, context.relevant.sessions.length > 0 && context.relevant.knowledge.length > 0);
  holds(`${name}: no hint`, context.relevant.knowledgeHint === undefined);
  holds(`${name}: within the budget`, JSON.stringify(context).length <= 9_800);
  const recall = w.store.recall({ q: TASK, projectRoot: w.root, limit: 8 });
  const hits = (type) => recall.hits.filter((hit) => hit.type === type).length;
  holds(`${name}: recall counts`, hits("session") + (of(recall, "sessions")?.count ?? 0) === s && hits("knowledge") + (of(recall, "knowledge")?.count ?? 0) === k);
  const search = w.store.searchForAgent(TASK, w.root);
  holds(`${name}: search counts`, search.hits.length + (of(search, "sessions")?.count ?? 0) === s);
  w.close();
}
{
  // A record below the 10% word coverage is no match: it is neither shown nor counted.
  const w = world();
  const { root } = w.addProject("weak");
  for (let i = 0; i < 40; i += 1) w.session(root, `common note ${i}`, { summary: `common ${i}` });
  w.session(root, "alder birch cedar dogwood elm fir");
  settle(w.store);
  const recall = w.store.recall({ q: "common alder birch cedar dogwood elm fir", projectRoot: root, limit: 1 });
  holds("weak records are not counted", recall.hits.length === 1 && recall.omitted === undefined);
  w.close();
}
{
  const w = world();
  const { root } = w.addProject("terms");
  w.knowledge(root, "zebra");
  for (let i = 0; i < 9; i += 1) w.session(root, Array.from({ length: 20 }, (_, word) => `word${word}`).join(" "));
  settle(w.store);
  const words = Array.from({ length: 34 }, (_, i) => `word${i}`).join(" ");
  const recall = w.store.recall({ q: words, projectRoot: root, limit: 1 });
  holds("words past the 32nd make the count approximate", recall.omitted?.[0]?.approximate === true);
  const context = w.store.getContext(root, { task: `${words} zebra` });
  holds("no hint about words that were not searched", context.relevant.knowledgeHint === undefined);
  w.close();
}
{
  const load = (path) => import(pathToFileURL(join(resolve(process.env.WI_REPO ?? "."), path)).href);
  const { createWorkIntelligenceMcpServer } = await load("apps/mcp/dist/server.js");
  const { LATEST_SCHEMA_VERSION } = await load("packages/storage/dist/index.js");
  const w = seed(30, 12);
  const sdk = createRequire(join(resolve(process.env.WI_REPO ?? "."), "apps/mcp/package.json"));
  const { Client } = await import(pathToFileURL(sdk.resolve("@modelcontextprotocol/sdk/client/index.js")).href.replace("/cjs/", "/esm/"));
  const { InMemoryTransport } = await import(pathToFileURL(sdk.resolve("@modelcontextprotocol/sdk/inMemory.js")).href.replace("/cjs/", "/esm/"));
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "cases", version: "1.0.0" });
  await createWorkIntelligenceMcpServer(w.store, "9.9.9", LATEST_SCHEMA_VERSION).connect(far);
  await client.connect(near);
  const call = async (name, input) => {
    const { content } = await client.callTool({ name: "work_read", arguments: { operation: name, arguments: input } });
    try {
      return JSON.parse(content[0].text);
    } catch {
      return { hits: [], refused: content[0].text };
    }
  };
  const recall = await call("work_recall", { q: TASK, projectRoot: w.root });
  holds("the Agent's work_recall carries the counts", of(recall, "sessions")?.count > 0 && of(recall, "knowledge")?.count === 12);
  const search = await call("work_search", { q: TASK, projectRoot: w.root });
  holds("the Agent's work_search carries the count", of(search, "sessions")?.count === 10);
  if (process.env.SHOW) console.log(recall);
  const typed = await call("work_recall", { q: TASK, projectRoot: w.root, types: ["knowledge"], limit: 30 });
  holds("the read that readWith names reaches the Knowledge", typed.hits?.length === 12);
  await client.close();
  w.close();
}
console.log(failed.length === 0 ? "all rules hold" : `FAILED (${failed.length}):\n- ${failed.join("\n- ")}`);
process.exitCode = failed.length === 0 ? 0 : 1;
