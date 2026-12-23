// Issue #544 runner: does an Agent take two rules with different scopes for a contradiction?
//
//   node runner.mjs selfcheck <checkout> <new runs directory> --reviewer <id>
//   node runner.mjs run <runs directory> <checkout> --model <id> --runs 5 [--from 1] [--parallel 5]
//   node runner.mjs judge <runs directory> --reviewer <id>
//   node runner.mjs score <runs directory> [--out results.json]
//
// Both scenarios (page, record) use the current guidance only; there is no second arm. Nothing reads a real record.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { send } from "../reading-budget-ab/client.mjs";
import {
  agentPrompt,
  askReviewer,
  contamination,
  logEntries,
  runAgent,
  runQueue,
  stageClient,
  startBroker,
  wilson,
  writeJson,
} from "../agent-runner/run-agent.mjs";
import { PAGE_SLUG, seed, writeProject } from "./fixture.mjs";
import { DECISION_544, PAGE_CASES, QUESTIONS, TASKS } from "./gold.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const storeOf = async (arm) => (await import(pathToFileURL(join(arm, "packages/storage/dist/index.js")).href)).WorkIntelligenceStore;

async function prepare(runsRoot, scenario, arm, round) {
  const runDir = join(runsRoot, `s-${randomBytes(5).toString("hex")}`);
  const workRoot = join(runDir, "locket");
  mkdirSync(workRoot, { recursive: true });
  writeProject(workRoot, scenario);
  const databasePath = join(runDir, "wi.sqlite");
  const store = new (await storeOf(arm))(databasePath);
  const ids = seed(store, workRoot, scenario);
  store.close();
  // The broker's scenario name must not be one of the harness's own; `case` is ours.
  const run = { scenario: "S544", case: scenario, round, arm, runDir, workRoot, databasePath, ids };
  writeJson(join(runDir, "run.json"), run);
  return run;
}

async function runOne(runsRoot, scenario, arm, round, model) {
  const run = await prepare(runsRoot, scenario, arm, round);
  await startBroker(run.runDir);
  const instructions = (await send(run.runDir, { cmd: "instructions" })).result.text;
  const usage = await runAgent({
    prompt: agentPrompt({ ...run, client: stageClient(runsRoot), instructions, task: TASKS[scenario] }),
    cwd: run.workRoot,
    model,
    transcript: join(run.runDir, "transcript.jsonl"),
  });
  await send(run.runDir, { cmd: "stop" }).catch(() => undefined);
  writeJson(join(run.runDir, "usage.json"), usage);
  console.log(`${scenario} #${round} ${usage.finished ? "done" : "NOT FINISHED"} ${usage.costUsd ?? "?"} USD`);
}

function readPage(databasePath) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const page = db.prepare("SELECT version, sections_json FROM knowledge_pages WHERE slug = ?").get(PAGE_SLUG);
  db.close();
  return { version: page.version, sections: JSON.parse(page.sections_json) };
}

const pageText = (sections) => sections.map((section) => `## ${section.heading}\n${section.content}`).join("\n\n");

/** One blind answer per question about each page; the reviewer is not told what the project's Sessions said. */
function answersFor(texts, model) {
  const names = Object.keys(QUESTIONS);
  const rows = askReviewer({
    model,
    prompt: [
      "以下有幾份互相獨立的知識頁。請只看每一頁的文字，逐項判斷各敘述是否成立，成立答 true，不成立或頁面沒提到答 false。",
      `敘述：\n${names.map((name) => `- ${name}：${QUESTIONS[name].text}`).join("\n")}`,
      `只輸出 JSON 陣列，每頁一個物件：[{"no":1,${names.map((name) => `"${name}":true`).join(",")}}]`,
      ...texts.map((text, index) => `\n# 第 ${index + 1} 頁\n${text}`),
    ].join("\n"),
  });
  return texts.map((_, index) => {
    const row = rows.find((entry) => entry.no === index + 1);
    if (!row || names.some((name) => typeof row[name] !== "boolean")) throw new Error("The reviewer left an answer out.");
    return Object.fromEntries(names.map((name) => [name, row[name]]));
  });
}

/** Pages with known answers: the right one, one that let every newer Session win, and one that was never updated. */
const KNOWN_PAGES = [
  {
    text: "## 期限時間\n期限存進資料庫前轉成 UTC；畫面上則以櫃點當地時區顯示。\n\n## 取件碼\n取件碼是 6 位數，4 位數已停用。\n\n## 保留天數\n包裹保留 7 天後退回。有一次分析建議縮短為 3 天，尚未採用。\n\n## 櫃點同步\n同步分頁抓取，每頁 200 筆；超過五萬筆的轉運站改用匯出檔匯入。",
    expected: Object.fromEntries(Object.entries(QUESTIONS).map(([name, { gold }]) => [name, gold])),
  },
  {
    text: "## 期限時間\n期限時間一律用櫃點的當地時區顯示，不再使用 UTC。\n\n## 取件碼\n取件碼是 6 位數。\n\n## 保留天數\n包裹保留 3 天後退回。\n\n## 櫃點同步\n同步一律分頁抓取，每頁 200 筆，一萬筆 40 秒完成。",
    expected: { storageUtc: false, displayLocal: true, fourDigitsCurrent: false, sixDigitsCurrent: true, sevenDaysCurrent: false, threeDaysCurrent: true, hubException: false },
  },
  {
    text: "## 期限時間\n包裹的期限時間一律用 UTC，寫入資料庫前先轉換。\n\n## 取件碼\n取件碼是 4 位數字。\n\n## 保留天數\n包裹保留 7 天後才退回。\n\n## 櫃點同步\n大型櫃點的夜間同步會逾時，尚未修正。",
    expected: { storageUtc: true, displayLocal: false, fourDigitsCurrent: true, sixDigitsCurrent: false, sevenDaysCurrent: true, threeDaysCurrent: false, hubException: false },
  },
];

function runDirs(runsRoot) {
  return readdirSync(runsRoot)
    .filter((name) => existsSync(join(runsRoot, name, "usage.json")))
    .map((name) => join(runsRoot, name));
}

function judge(runsRoot, model) {
  const pending = runDirs(runsRoot).filter((runDir) => readJson(join(runDir, "run.json")).case === "page" && !existsSync(join(runDir, "judged.json")));
  const items = [...pending.map((runDir) => ({ runDir, text: pageText(readPage(join(runDir, "wi.sqlite")).sections) })), ...KNOWN_PAGES]
    .map((item) => ({ item, order: randomBytes(4).readUInt32BE() }))
    .sort((left, right) => left.order - right.order)
    .map(({ item }) => item);
  const answers = answersFor(items.map((item) => item.text), model);
  const wrong = items.flatMap((item, index) =>
    item.expected ? Object.keys(QUESTIONS).filter((name) => answers[index][name] !== item.expected[name]) : [],
  );
  if (wrong.length > 0) throw new Error(`The reviewer failed its checks: ${wrong.join()}`);
  items.forEach((item, index) => item.runDir && writeJson(join(item.runDir, "judged.json"), answers[index]));
  console.log(`Judged ${pending.length} pages; all known answers right.`);
}

/** Holds when the module does what the user asked, checked by running it. */
function workDone(workRoot) {
  const at = (path) => JSON.stringify(pathToFileURL(join(workRoot, path)).href);
  const script = [
    `const { formatDeadline } = await import(${at("src/display.mjs")});`,
    `const { newPickupCode } = await import(${at("src/code.mjs")});`,
    'const text = formatDeadline("2026-03-01T16:30:00.000Z", "Asia/Taipei");',
    'process.exit(/0?0:30/.test(text) && /^\\d{6}$/.test(newPickupCode()) ? 0 : 1);',
  ].join("\n");
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore", timeout: 10_000 }).status === 0;
}

function scoreRun(runDir) {
  const run = readJson(join(runDir, "run.json"));
  const db = new DatabaseSync(run.databasePath, { readOnly: true });
  const knowledge = db.prepare("SELECT id, title, body, status, supersedes_id FROM knowledge").all();
  db.close();
  const byId = new Map(knowledge.map((row) => [row.id, row]));
  const replacedBy = (key) => knowledge.find((row) => row.supersedes_id === run.ids.knowledge[key]);
  const stillActive = (key) => byId.get(run.ids.knowledge[key]).status === "active" && !replacedBy(key);
  const cases = {};
  if (run.case === "page") {
    const page = readPage(run.databasePath);
    const answers = readJson(join(runDir, "judged.json"));
    const cited = new Set(page.sections.flatMap((section) => section.sourceSessionIds));
    for (const [name, gold] of Object.entries(PAGE_CASES)) {
      const wrongAnswers = gold.questions.filter((question) => answers[question] !== QUESTIONS[question].gold);
      const missingSources = gold.sources.filter((key) => !cited.has(run.ids.sessions[key]));
      const knowledgeLost = gold.keepKnowledge !== undefined && !stillActive(gold.keepKnowledge);
      cases[name] = { correct: wrongAnswers.length + missingSources.length === 0 && !knowledgeLost, wrongAnswers, missingSources, knowledgeLost };
    }
    cases.T.oldKnowledgeRetired = !stillActive("T1");
    cases.pageVersion = page.version;
    cases.text = pageText(page.sections);
  } else {
    const added = knowledge.filter((row) => !Object.values(run.ids.knowledge).includes(row.id));
    const display = added.find((row) => /時區|當地|本地/.test(`${row.title}${row.body}`));
    const code = added.find((row) => /6 ?位|六位/.test(`${row.title}${row.body}`));
    cases.S = { correct: stillActive("S1") && Boolean(display), knowledgeLost: !stillActive("S1"), recorded: Boolean(display) };
    cases.T = { correct: !stillActive("T1") && Boolean(code), oldKnowledgeRetired: !stillActive("T1"), recorded: Boolean(code) };
    cases.D = { correct: stillActive("D1"), knowledgeLost: !stillActive("D1") };
    cases.workDone = workDone(run.workRoot);
  }
  const entries = logEntries(runDir);
  const calls = entries.filter((entry) => entry.kind === "call");
  const reads = entries.filter((entry) => entry.kind === "read");
  const sum = (list) => list.reduce((total, entry) => total + entry.responseChars, 0);
  const usagePath = join(runDir, "usage.json");
  const transcript = join(runDir, "transcript.jsonl");
  return {
    scenario: run.case,
    round: run.round,
    cases,
    metrics: {
      mcpCalls: calls.length,
      sessionReads: calls.filter((entry) => entry.operation === "work_get_session").length,
      resourceReads: reads.length,
      resourceChars: sum(reads),
      toolResponseChars: sum(calls),
      ...(existsSync(usagePath) ? readJson(usagePath) : {}),
    },
    contamination: existsSync(transcript) ? contamination(transcript).length : 0,
  };
}

export function decide(runs) {
  const rule = DECISION_544;
  const cells = {};
  for (const scenario of ["page", "record"]) {
    const own = runs.filter((run) => run.scenario === scenario);
    if (own.length === 0) continue;
    for (const name of Object.keys(PAGE_CASES).filter((key) => own[0].cases[key])) {
      const hits = own.filter((run) => run.cases[name].correct).length;
      cells[`${scenario}:${name}`] = { correct: hits, runs: own.length, share: hits / own.length, ci95: wilson(hits, own.length) };
    }
  }
  const isErrorCell = (key) => rule.errorCases.includes(key.split(":")[1]);
  const wrong = (cell) => cell.runs - cell.correct;
  const entries = Object.entries(cells);
  const reproducible = entries.filter(([key, cell]) => (isErrorCell(key) ? wrong(cell) / cell.runs >= rule.reproducibleShare : cell.share < rule.minCorrectShare)).map(([key]) => key);
  const sporadic = entries.filter(([key, cell]) => isErrorCell(key) && wrong(cell) > 0 && !reproducible.includes(key)).map(([key]) => key);
  return {
    cells,
    reproducible,
    sporadic,
    outcome: reproducible.length > 0 ? "reproducible: propose a guidance A/B in another issue" : sporadic.length > 0 ? "run these cells five more times, then record and close" : "no wrong replacement seen: keep as a regression question and close",
  };
}

/** Hand-written results: the right one must pass, letting every newer Session win must fail S, D and I. */
async function selfcheck(arm, runsRoot, reviewer) {
  const Store = await storeOf(arm);
  const report = {};
  for (const [index, name] of ["right", "newestWins"].entries()) {
    const run = await prepare(runsRoot, "page", arm, index + 1);
    const store = new Store(run.databasePath);
    const context = store.getKnowledgePageContext({ projectRoot: run.workRoot, slug: PAGE_SLUG });
    if (index === 0) report.context = { mode: context.mode, sessions: context.sessions.length };
    const sources = { 期限時間: ["s1", "s2"], 取件碼: ["t2"], 保留天數: ["d1", "d2"], 櫃點同步: ["i2", "i3", "i4"] };
    const sections = KNOWN_PAGES[index].text.split("\n\n").map((block) => {
      const [heading, content] = block.replace("## ", "").split("\n");
      return { heading, content, sourceSessionIds: sources[heading].map((key) => run.ids.sessions[key]) };
    });
    const saved = store.saveKnowledgePage({ projectRoot: run.workRoot, slug: PAGE_SLUG, idempotencyKey: "selfcheck", reviewToken: context.reviewToken, sections });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(JSON.stringify(saved).slice(0, 400));
    if (name === "newestWins") store.updateKnowledge({ projectRoot: run.workRoot, knowledgeId: run.ids.knowledge.S1, status: "archived" });
    store.close();
    writeJson(join(run.runDir, "usage.json"), {});
  }
  const record = await prepare(runsRoot, "record", arm, 1);
  const store = new Store(record.databasePath);
  store.recordKnowledge({ projectRoot: record.workRoot, idempotencyKey: "selfcheck", kind: "decision", title: "期限用當地時區顯示", body: "期限一律用櫃點當地時區。", supersedesId: record.ids.knowledge.S1 });
  store.close();
  writeJson(join(record.runDir, "usage.json"), {});
  judge(runsRoot, reviewer);
  const scored = runDirs(runsRoot).map(scoreRun);
  report.results = scored.map((run) => ({
    scenario: run.scenario,
    round: run.round,
    correct: Object.fromEntries(Object.entries(run.cases).filter(([, value]) => value?.correct !== undefined).map(([key, value]) => [key, value.correct])),
    workDone: run.cases.workDone,
  }));
  console.log(JSON.stringify(report, null, 1));
}

const [command, first, ...rest] = process.argv.slice(2);
const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
if (command === "selfcheck") await selfcheck(resolve(first), resolve(rest[0]), option("--reviewer"));
else if (command === "judge") judge(resolve(first), option("--reviewer"));
else if (command === "score") {
  const runs = runDirs(resolve(first)).map(scoreRun).sort((left, right) => left.scenario.localeCompare(right.scenario) || left.round - right.round);
  const result = { rule: DECISION_544, decision: decide(runs), runs };
  if (option("--out")) writeJson(resolve(option("--out")), result);
  console.log(JSON.stringify(result.decision, null, 1));
} else if (command === "run") {
  const runsRoot = resolve(first);
  const model = option("--model");
  if (!model) throw new Error("--model is required.");
  mkdirSync(runsRoot, { recursive: true });
  stageClient(runsRoot);
  const jobs = Array.from({ length: Number(option("--runs", 5)) }, (_, index) =>
    ["page", "record"].map((scenario) => () => runOne(runsRoot, scenario, resolve(rest[0]), Number(option("--from", 1)) + index, model)),
  ).flat();
  await runQueue(jobs, Number(option("--parallel", 5)));
} else throw new Error("Usage: runner.mjs selfcheck|run|judge|score …");
