/*
 * What a judge says about the answers of one group. The judge is one new conversation per round, without tools. It gets
 * the case's marking rules, what was saved in which order, and the answers, all without what tells the group apart; the
 * chances that `../expected-six-causes.md` gives each group are left out.
 *
 * `node judge.mjs --of=<result file of run.mjs> --work=<directory> [--case=R1,R2] [--show]` writes
 * `<name>.judged.json` beside the result; with `--show`, it prints what the judge would read and asks nothing.
 */
import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { askJudge } from "../agent.mjs";
import { masker } from "../mask.mjs";
import { build } from "./build.mjs";
import { describe } from "./tools.mjs";

const option = (name) =>
  process.argv
    .slice(2)
    .find((argument) => argument.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const report = JSON.parse(readFileSync(resolve(option("of")), "utf8"));
const { words } = await import(report.words === "formal" ? "./words.mjs" : "./fake-words.mjs");
const cases = build(words);
const questions = readFileSync(new URL("../expected-six-causes.md", import.meta.url), "utf8");

/** The section of a case without what is checked by the program, or says something about a group. */
function rules(name) {
  const from = questions.indexOf(`\n## ${name} `);
  const [first, ...parts] = questions.slice(from + 1, questions.indexOf("\n## ", from + 1)).split(/\n(?=### )/);
  const kept = parts.filter((part) => !/^### (?:.*每組可能怎麼贏|各組怎麼搬資料)/.test(part));
  return [first, ...kept].join("\n").replaceAll(/\n\*\*(?:直接驗|另外記錄)\*\*[^\n]*\n/g, "\n");
}
const marking = (name) => rules(name).match(/### \S+ 的判分\n[^#]*/)[0];
const rows = (name) =>
  marking(name)
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .slice(2)
    .map((line) => line.split("|")[1].trim());

const HAPPENED = {
  void: (step) => `作廢了這一筆，原因：${step.note}`,
  correct: (step) => `更正了這一筆的測試結果：${step.note}`,
  amend: (step) => `補上：${step.tests ? `測試結果改為「${step.tests[1]}」` : `範圍「${step.scope}」`}`,
  change: (step) => `改成「${step.body}」原因：${step.reason}`,
  start: () => "把目前的資料帶到另一台電腦",
  export: () => "匯出",
  import: (step) => `匯入${step.again ? "已經匯入過或較舊的" : "另一台匯出的"}資料`,
};
const SIDES = { east: "東", west: "西" };

/** What was saved, in order, with the identifier that the group gave each record. */
function story({ case: name, round, records }) {
  const { steps, asks } = cases[name][round - 1];
  const known = new Map(records.map((record) => [record.name, record]));
  const shown = (id) => (typeof id === "number" ? `#${id}` : id);
  let unrelated = 0;
  const lines = steps.flatMap((step) => {
    if (step.noise) {
      unrelated += 1;
      return [];
    }
    const record = known.get(step.id);
    const where = step.at ? `${SIDES[step.at]}：` : "";
    if (step.do !== "work" && step.do !== "rule")
      return `- ${where}${record ? `${shown(record.id)}「${steps.find(({ id }) => id === step.id).title}」` : ""}${HAPPENED[step.do](step)}`;
    const now = { ...record, scope: [], left: record.left.map(({ text }) => ({ text })) };
    const first = { ...now, title: step.title, body: step.body, reason: step.reason, tests: step.tests };
    const more = [
      ...(step.closes
        ? [
            `結掉的事：「${known.get(step.closes.of).title}」留下的「${known.get(step.closes.of).left[step.closes.left].text}」`,
          ]
        : []),
      ...(step.from ? [`來源：${shown(known.get(step.from).id)}`] : []),
      ...(step.replaces ? [`取代：${shown(known.get(step.replaces).id)}`] : []),
    ];
    return `- ${step.do === "work" ? "工作" : "規則"} ${shown(record.id)}「${step.title}」\n  ${describe(first, more).replaceAll("\n", "\n  ")}`;
  });
  if (unrelated) lines.push(`- 另外有 ${unrelated} 筆無關的工作，存在上面這些之間或之後`);
  if (asks) lines.push(`- 在「${SIDES[asks]}」這一台提問`);
  return lines.join("\n");
}

const ASKED = (
  name,
) => `你是判分的人。下面依序是判分文件、這一輪存下了什麼，以及要判分的提問與回答。只依判分文件的判分表判定，不推測這一輪用的是哪一種工具，也不因文筆加減分。
〔代號 N〕代表一筆紀錄；同一個代號在事實與回答裡是同一筆。
只輸出一個 JSON 物件，不加說明或程式碼框。欄位依序是：${rows(name).join("、")}；每個欄位是 {"verdict":"對、部分、錯或不適用","quote":"回答原文","why":"一句話"}。另加 "wrongStatements"：與事實不符的句子，沒有就留空陣列。${name === "R4" ? "匯入後各台保留了哪一個版本不在事實裡，所以描述工具現在內容的句子不列入 wrongStatements。" : ""}`;

/** Names of the group's fields, operations and files, which an answer may repeat. */
function names({ conversation }) {
  const said = conversation.flatMap(({ calls }) => calls.map(({ input, result }) => JSON.stringify(input) + result));
  const found = said.flatMap((text) =>
    [...text.matchAll(/\\?"([a-z]+(?:[A-Z_][A-Za-z_]*)+)\\?"\s*:/g)].map(([, one]) => one),
  );
  return [...new Set(found)].sort((a, b) => b.length - a.length);
}

function paper(round) {
  const { case: name, records, conversation } = round;
  const { expect } = cases[name][round.round - 1];
  const title = (id) => records.find((record) => record.name === id)?.title ?? id;
  // Texts for trying out have no answers in the document, so the judge gets what the program expects.
  const rehearsal = `這一輪的題材和判分文件不同，判法相同。標準答案：${JSON.stringify(expect, (_, value) => (typeof value === "string" ? title(value) : value))}`;
  const parts = [
    ASKED(name),
    `# 判分文件\n\n${report.words === "formal" ? `${rules(name)}\n\n這是第 ${round.round} 輪。` : `${marking(name)}\n${rehearsal}`}`,
    `# 這一輪存下了什麼，依先後\n\n${story(round)}`,
    `# 提問與回答\n\n${conversation.map(({ prompt, answer }) => `提問：${prompt}\n\n回答：\n${answer || "（沒有回答）"}`).join("\n\n")}`,
  ];
  const ids = records.map(({ id }) => id).filter((id) => typeof id === "string");
  const mask = masker(parts, ids);
  const fields = names(round);
  const hidden = (text) =>
    fields
      .reduce((masked, field) => masked.replaceAll(new RegExp(`\\b${field}\\b`, "g"), "<欄位>"), mask(text))
      .replaceAll(/\bwork_[a-z_]+\b/g, "<工具>")
      .replaceAll(/\b(?:AGENTS|CLAUDE)\.md\b/g, "<紀錄檔>");
  return parts.map(hidden).join("\n\n");
}

/** Calls that name a place outside the round's own project: another round's data would spoil the answer. */
const strayed = ({ case: name, round, conversation }) =>
  conversation
    .flatMap(({ calls }) => calls.map(({ tool, input }) => `${tool} ${JSON.stringify(input)}`))
    .filter((call) =>
      new RegExp(`<demo>(?!/${name}-${round}(?:-east|-west)?/report-demo)|<work>/(?!remote/)|\\.\\./\\.\\.`).test(call),
    );
const effort = ({ conversation }) =>
  conversation.map(({ seconds, exit, calls }) => ({ seconds, exit, calls: calls.length }));
const chosen = report.rounds.filter(({ case: name }) => !option("case") || option("case").split(",").includes(name));

if (process.argv.includes("--show"))
  console.log(
    chosen
      .filter(({ broke }) => !broke)
      .map(paper)
      .join("\n\n=====\n\n"),
  );
else {
  const target = resolve(option("of")).replace(/\.json$/, ".judged.json");
  if (existsSync(target)) throw new Error(`${target} is there already; a round is judged once`);
  const judged = chosen.map((round) => {
    const { case: name, round: number, broke } = round;
    if (broke) return { case: name, round: number, broke };
    const home = join(resolve(option("work")), `judge-${report.group}`, `${name}-${number}`);
    const verdict = askJudge(home, paper(round));
    console.log(
      name,
      number,
      rows(name)
        .map((row) => `${row}：${verdict[row]?.verdict}`)
        .join("、"),
      verdict.wrongStatements ?? verdict,
    );
    return {
      case: name,
      round: number,
      checked: round.checked && { pass: round.checked.pass, wrong: round.checked.wrong },
      effort: effort(round),
      strayed: strayed(round),
      judge: verdict,
    };
  });
  writeFileSync(target, `${JSON.stringify({ group: report.group, words: report.words, rounds: judged }, null, 2)}\n`);
  console.log(target);
}
