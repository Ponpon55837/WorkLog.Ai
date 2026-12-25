// Random worlds against a truth kept while writing them (which record holds a task word or covers a path), never read
// back from the product. Usage: WI_REPO=<prototype> WI_BASE=<baseline> node property.mjs <first seed> <count>
import console from "node:console";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { random, settle, world } from "./world.mjs";

const SPEC = process.env.P3_SPEC === "1";
const Base = process.env.WI_BASE
  ? (await import(pathToFileURL(join(process.env.WI_BASE, "packages/storage/dist/index.js")).href)).WorkIntelligenceStore
  : undefined;
const WORDS = ["kestrel", "sluice", "lantern"];
const BUDGET = 9_800;
const first = Number(process.argv[2] ?? 1);
const count = Number(process.argv[3] ?? 50);
const totals = { worlds: 0, answers: 0, failures: 0, chars: 0, baseChars: 0, sessionsLost: 0, worldsWithSessionsLost: 0, strongerSessionLost: 0, pendingLost: 0, pathKnowledgeLost: 0, knowledgeGained: 0, over: 0, kZeroWrong: 0, sZeroWrong: 0 };
const examples = {};
const fail = (kind, seed, detail) => {
  totals.failures += 1;
  (examples[kind] ??= { times: 0, seed, detail }).times += 1;
};

for (let seed = first; seed < first + count; seed += 1) {
  const next = random(seed * 7919);
  const chance = (share) => next() < share;
  const int = (max) => Math.floor(next() * max);
  const w = world({ file: true });
  const main = w.addProject("weir");
  const other = w.addProject("other");
  const paused = w.addProject("paused");
  const truth = { session: new Map(), knowledge: new Map() };
  const heavy = chance(0.5);
  const phrase = () => {
    const words = WORDS.filter(() => chance(0.35));
    return { words, text: [...words, ...Array.from({ length: 5 + int(heavy ? 60 : 8) }, () => `plain${int(400)}`)].join(" ") };
  };
  const linked = [];
  const nSessions = int(45);
  const nKnowledge = int(30);
  const order = [...Array(nSessions).fill("s"), ...Array(nKnowledge).fill("k")].sort(() => next() - 0.5);
  order.forEach((kind, position) => {
    const project = chance(0.12) ? other : chance(0.1) ? paused : main;
    const title = phrase();
    const body = phrase();
    if (position < 3) title.text = `${WORDS[position]} ${title.text}`, title.words.push(WORDS[position]);
    const covers = chance(0.15);
    const words = new Set([...title.words, ...body.words]);
    const secret = chance(0.05);
    if (kind === "s") {
      const id = w.session(project.root, title.text.slice(0, 180), {
        summary: `${body.text}${secret ? " <private>kestrel sluice lantern</private>" : ""}`,
        changedFiles: covers ? ["src/gate/open.ts"] : ["src/none/x.ts"],
        decisions: chance(0.4) ? [`Choice ${position} ${"because of plain reasons ".repeat(heavy ? 8 : 1)}`] : [],
        nextSteps: chance(0.3) ? [`Check ${position} ${"the plain gauge again ".repeat(heavy ? 10 : 1)}`] : [],
      });
      const voided = chance(0.08);
      if (voided) {
        const result = w.store.setSessionVoid({ sessionId: id, voided: true, reason: "fictional" });
        if (result.outcome !== "session_void_updated") throw new Error(JSON.stringify(result));
      } else {
        if (project !== paused) truth.session.set(id, { words, covers, project });
        if (project === main && chance(0.1)) linked.push(id);
      }
    } else {
      const id = w.knowledge(project.root, title.text.slice(0, 180), { body: body.text, appliesTo: covers ? ["src/gate/**"] : [] });
      if (chance(0.08)) {
        const result = w.store.updateKnowledge({ knowledgeId: id, projectRoot: project.root, status: "archived" });
        if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
      } else {
        if (project !== paused) truth.knowledge.set(id, { words, covers, project });
        if (project === main && chance(0.06)) w.store.setKnowledgeConvention({ projectRoot: main.root, knowledgeId: id, confirmed: true });
      }
    }
  });
  w.store.updateProject(paused.id, { status: "paused" });
  settle(w.store);
  totals.worlds += 1;

  for (const [root, focus] of [
    [main.root, { task: WORDS.join(" ") }],
    [main.root, { task: WORDS.join(" "), paths: ["src/gate/open.ts"], linkedSessionIds: linked.slice(0, 20) }],
    [undefined, { task: WORDS.join(" ") }],
  ]) {
    const context = w.store.getContext(root, focus);
    totals.answers += 1;
    const { relevant } = context;
    const matching = (type) =>
      new Set([...truth[type]].filter(([, r]) => (root === undefined || r.project === main) && (r.words.size > 0 || (focus.paths && r.covers))).map(([id]) => id));
    const supplements = relevant.supplements ?? [];
    for (const [type, section, list, elsewhere] of [
      ["session", "relevant.sessions", relevant.sessions, [...context.recentSessions, ...supplements]],
      ["knowledge", "relevant.knowledge", relevant.knowledge, [...context.recentKnowledge, ...supplements, ...(context.conventions?.items ?? [])]],
    ]) {
      const all = matching(type);
      const shown = new Set([...list, ...(SPEC ? [] : elsewhere)].map(({ id }) => id));
      const left = [...all].filter((id) => !shown.has(id));
      const omission = context.omitted?.find((entry) => entry.section === section);
      if ((omission?.count ?? 0) !== left.length) fail(`${type}: count`, seed, { said: omission?.count ?? 0, truth: left.length, all: all.size });
      const named = [...(omission?.ids ?? []), ...(omission?.entries ?? []).map(({ id }) => id)];
      if (named.length + (omission?.moreIds ?? 0) !== (omission?.count ?? 0)) fail(`${type}: named + moreIds`, seed, omission);
      if (named.some((id) => !left.includes(id))) fail(`${type}: named is shown or no match`, seed, named.length);
      if (list.some(({ id }) => !all.has(id))) fail(`${type}: shown is no match`, seed);
      if (all.size > 0 && list.length === 0) totals[type === "session" ? "sZeroWrong" : "kZeroWrong"] += 1;
      if (new Set([...list, ...elsewhere].map(({ id }) => id)).size && named.some((id) => elsewhere.some((e) => e.id === id))) fail(`${type}: named though shown elsewhere`, seed);
    }
    if ((relevant.knowledgeHint !== undefined) !== (matching("knowledge").size === 0)) fail("hint", seed, relevant.knowledgeHint);
    const block = context.conventions ? `,"conventions":${JSON.stringify(context.conventions)}`.length : 0;
    const chars = JSON.stringify(context).length;
    totals.chars += chars;
    const over = chars > BUDGET + block;
    const declared = context.omitted?.some((entry) => entry.section === "budget");
    if (over) totals.over += 1;
    if (over && !declared) fail("over the budget, unsaid", seed, chars - BUDGET - block);
    if (Base) {
      const reader = new Base(w.databasePath);
      const base = reader.getContext(root, focus);
      reader.close();
      totals.baseChars += JSON.stringify(base).length;
      const now = new Set(relevant.sessions.map(({ id }) => id));
      const lost = base.relevant.sessions.filter(({ id }) => !now.has(id));
      totals.sessionsLost += lost.length;
      if (lost.length > 0) totals.worldsWithSessionsLost += 1;
      const weakest = Math.min(...relevant.knowledge.map(({ score }) => score));
      if (lost.some(({ score }) => score > weakest)) totals.strongerSessionLost += 1;
      totals.pendingLost += Math.max(0, base.pendingOutstandingItems.length - context.pendingOutstandingItems.length);
      totals.knowledgeGained += relevant.knowledge.length - base.relevant.knowledge.length;
      const pointers = (answer) => (answer.omitted ?? []).filter((e) => e.section === "relevant.knowledge").flatMap((e) => e.entries ?? []).filter((e) => e.path).map((e) => e.id);
      const visible = new Set([...pointers(context), ...relevant.knowledge.map((k) => k.id), ...context.recentKnowledge.map((k) => k.id)]);
      totals.pathKnowledgeLost += pointers(base).filter((id) => !visible.has(id)).length;
    }
  }
  w.close();
}
console.log(JSON.stringify({ spec: SPEC, ...totals, examples }));
