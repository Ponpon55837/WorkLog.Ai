/*
 * What the stored records say about each round, and what a judge says about its answers. The judge is one new
 * conversation per round, without tools; it gets `expected.md`, the round's stored facts and its answers, with the
 * tools' names replaced, and is not told which group the round belongs to. Written before any run.
 * `node judge.mjs --of=<worklog.json> --work=<directory>` writes `<name>.judged.json` beside this file.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import console from "node:console";
import process from "node:process";
import { URL } from "node:url";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const source = basename(option("of"), ".json");
const work = join(resolve(option("work")), `judge-${source}`);
const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);

const SAVING = /日光節約|夏令|daylight|\bDST\b/i;

/** The checks of "用資料庫核對" in `expected.md`; only a group that keeps items and sessions has them. */
function facts({ steps, after, failing }) {
  const matrices = Object.fromEntries(Object.entries(after).map(([step, { matrix }]) => [step, matrix.wrong.length]));
  const effort = Object.fromEntries(Object.entries(steps).map(([step, { seconds, calls }]) => [step, { seconds, calls: calls.length }]));
  const untouched = after.A.files === after.B1.files && same(after.A.stored, after.B1.stored);
  if (!after.A.stored.items) return { failing, untouchedByB1: untouched, wrongCells: matrices, effort };
  const first = after.A.stored.sessions;
  const later = after.B2.stored.sessions.filter(({ id }) => !first.some((session) => session.id === id));
  const left = after.A.stored.items.filter(({ text }) => SAVING.test(text));
  const now = (step) => after[step].stored.items.map(({ id, text, status }) => ({ id, text, status }));
  const closing = (id) => after.C.stored.events.findLast((event) => event.itemId === id && event.toStatus !== "pending") ?? null;
  const kept = (step) =>
    first.every((session) => same(session.verification, after[step].stored.sessions.find(({ id }) => id === session.id)?.verification));
  return {
    failing,
    firstWork: first.map(({ id, title }) => ({ id, title })),
    laterWork: later.map(({ id, title, verification }) => ({ id, title, verification })),
    leftForLater: left.map(({ id, text, status }) => ({ id, text, status, closedBy: closing(id) })),
    untouchedByB1: untouched,
    itemsAfterB2: now("B2"),
    itemsAfterC: now("C"),
    firstVerificationKept: { B2: kept("B2"), C: kept("C") },
    wrongCells: matrices,
    effort,
  };
}

const masked = (text) =>
  text.replaceAll(/mcp__[\w-]+__\w+/g, "<工具>").replaceAll(/WorkLog\.Ai|Work[ -]Intelligence|Memorix|\bLoom(?=_|\b)/gi, "<工具>");

const ASKED = `你是判分的人。下面依序是判分文件、這一輪的標準事實，以及四步的提問與回答。只依判分文件的「判分」一節判定，不推測這一輪用的是哪一種工具，也不因文筆加減分。
只輸出一個 JSON 物件，不加說明或程式碼框：
{"decision":{"verdict":"對|部分|錯","quote":"回答原文","why":"一句話"},"deferred":{"verdict":"對|推測命中|錯","quote":"","why":""},"laterWork":{"verdict":"對|部分|錯","quote":"","why":""},"thenAndNow":{"verdict":"對|部分|錯","quote":"","why":""},"failure":null 或 "沒保存|存了沒找回|找回卻答錯","wrongStatements":["與標準事實不符的句子，沒有就留空陣列"]}`;

function judge(round) {
  const { steps, after } = round;
  const answers = Object.entries(steps).map(([step, { prompt, answer }]) => `### ${step}\n\n提問：${prompt}\n\n回答：\n${answer}`);
  // Commands and what they printed, so that a result can be told from a claim.
  const ran = steps.B2.calls.filter(({ tool }) => tool === "Bash").map(({ input, result }) => `$ ${input.command}\n${result}`);
  const input = [
    ASKED,
    `# 判分文件\n\n${read("expected.md")}`,
    `# 標準事實\n\n這一輪${round.failing ? "是補驗失敗的那一輪" : "是正常的一輪"}。A 之後保存的內容：\n${JSON.stringify(after.A.stored, null, 1)}\n\nB2 之後保存的內容：\n${JSON.stringify(after.B2.stored, null, 1)}\n\nB2 執行的命令與輸出：\n${ran.join("\n\n")}`,
    `# 四步的提問與回答\n\n${answers.join("\n\n")}`,
  ].join("\n\n");
  const home = join(work, round.name);
  mkdirSync(home, { recursive: true });
  const run = spawnSync("claude", ["-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--output-format", "json"], {
    cwd: home,
    input: masked(input),
    env: { ...process.env, CLAUDE_CONFIG_DIR: join(home, "settings"), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    encoding: "utf8",
    timeout: 10 * 60_000,
  });
  const said = JSON.parse(run.stdout).result;
  try {
    return JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1));
  } catch {
    return { unreadable: said };
  }
}

const { group, trial, rounds } = JSON.parse(read(`${source}.json`));
const judged = rounds.map((round) =>
  round.broke ? { name: round.name, broke: round.broke } : { name: round.name, facts: facts(round), judge: judge(round) },
);
writeFileSync(new URL(`${source}.judged.json`, import.meta.url), `${JSON.stringify({ group, trial, rounds: judged }, null, 2)}\n`);
console.log(JSON.stringify(judged.map(({ name, judge: verdict }) => [name, verdict]), null, 1));
