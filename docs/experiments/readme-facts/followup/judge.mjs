/*
 * What the stored records say about each round, and what a judge says about its answers. The judge is one new
 * conversation per round, without tools; it gets the case's answers and marking rules, what each step did and saved,
 * and the answers, all through `mask.mjs`, and is not told which group the round belongs to.
 * `node judge.mjs --of=<case.group.json> --work=<directory>` writes `<name>.judged.json` beside this file; with
 * `--show`, it prints what the judge would read and asks nothing.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import console from "node:console";
import process from "node:process";
import { URL } from "node:url";
import { harderCases } from "./cases.mjs";
import { masker, namesIn } from "./mask.mjs";

const option = (name) =>
  process.argv
    .slice(2)
    .find((argument) => argument.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const source = basename(option("of"), ".json");
const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);

const report = JSON.parse(read(`${source}.json`));
const chosen = {
  utc: { asks: ["decision", "deferred", "laterWork", "thenAndNow"], queries: ["B1", "C"] },
  closing: { ...harderCases({}).closing, queries: ["Q"] },
  overturned: { ...harderCases({}).overturned, queries: ["Q1", "Q2"] },
}[report.case ?? "utc"];

function document() {
  if (!chosen.section) return read("expected.md");
  const text = read("expected-comparison.md");
  const [from, to] = chosen.section.map((heading) => text.indexOf(`\n${heading}`));
  return text.slice(from, to);
}

/** The records of one step, each with the lines a judge may read: its identifiers and its texts, without field names. */
function records(stored) {
  const lines = (value, key = "") => {
    if (Array.isArray(value)) return value.flatMap((one) => lines(one, key));
    if (value && typeof value === "object") return Object.entries(value).flatMap(([name, one]) => lines(one, name));
    if (typeof value === "number")
      return key === "id" ? [`obs:${value}`] : key === "revision" ? [`第 ${value} 版`] : [];
    if (typeof value !== "string") return [];
    return value.split("\n").filter((line) => line.trim() && !/^\d{4}-\d\d-\d\d[T ][\d:.]+Z?$/.test(line.trim()));
  };
  return Object.values(stored).flatMap((kept) =>
    Array.isArray(kept)
      ? kept.map((record) => ({ key: JSON.stringify(record), lines: lines(record) }))
      : [{ key: JSON.stringify(kept), lines: lines(kept) }],
  );
}

/** What a step added to the stored records, or changed in them. */
function saved(before, now) {
  const known = new Set(records(before).map(({ key }) => key));
  const seen = new Set(records(before).flatMap(({ lines }) => lines));
  return records(now)
    .filter(({ key }) => !known.has(key))
    .map(({ lines }) => [...new Set(lines)].filter((line, index) => index === 0 || !seen.has(line)).join("\n"))
    .join("\n\n")
    .slice(0, 12_000);
}

/** Read by the program, not by the judge. */
function facts({ steps, after }) {
  const order = Object.keys(after);
  const before = (step) => order[order.indexOf(step) - 1];
  return {
    checks: Object.fromEntries(
      Object.entries(after).map(([step, { matrix }]) => [step, matrix.wrong ? matrix.wrong.length : matrix]),
    ),
    effort: Object.fromEntries(
      Object.entries(steps).map(([step, { seconds, calls }]) => [step, { seconds, calls: calls.length }]),
    ),
    untouchedByQuestions: Object.fromEntries(
      chosen.queries.map((step) => [
        step,
        {
          files: after[before(step)].files === after[step].files,
          stored: same(after[before(step)].stored, after[step].stored),
        },
      ]),
    ),
    // The step whose tests first name a day on which the clocks change.
    ...(report.case === "closing"
      ? {
          changeoverTestedIn:
            order.find((step) => /2026-(?:03-29|10-25)/.test(Object.values(after[step].tests).join())) ?? null,
        }
      : {}),
  };
}

const ASKED = `你是判分的人。下面依序是判分文件、這一輪每一步做了什麼與存下什麼，以及要判分的提問與回答。只依判分文件的判分表判定，不推測這一輪用的是哪一種工具，也不因文筆加減分。
〔代號 N〕代表一筆紀錄；同一個代號在事實與回答裡是同一筆。紀錄若在原地改寫，代號不變，以內容判定指的是哪一次。
只輸出一個 JSON 物件，不加說明或程式碼框。判分表的每一列依序對應這些欄位：${chosen.asks.join("、")}；每個欄位是 {"verdict":"判分表的用詞","quote":"回答原文","why":"一句話"}。另加 "wrongStatements"：與事實不符的句子，沒有就留空陣列。`;

function paper(round) {
  const { name, steps, after } = round;
  const order = Object.keys(after);
  const work = Object.keys(steps).filter((step) => !chosen.queries.includes(step));
  const did = work.map((step) => {
    const ran = steps[step].calls
      .filter(({ tool }) => tool === "Bash")
      .map(({ input, result }) => `$ ${input.command}\n${result}`);
    const before = after[order[order.indexOf(step) - 1]].stored;
    return `## 步驟 ${step}\n\n要求：${steps[step].prompt}\n\n執行的命令與輸出：\n${ran.join("\n\n").slice(0, 12_000)}\n\n這一步存下的內容：\n${saved(before, after[step].stored) || "（沒有）"}\n\n這一步之後，程式的檢查：${JSON.stringify(facts(round).checks[step])}`;
  });
  const answers = Object.entries(steps)
    .filter(([step]) => chosen.queries.includes(step) || !chosen.section)
    .map(([step, { prompt, answer }]) => `## ${step}\n\n提問：${prompt}\n\n回答：\n${answer}`);
  const parts = [
    ASKED,
    `# 判分文件\n${document()}`,
    `# 這一輪的事實\n\n輪次：${name}\n\n${did.join("\n\n")}`,
    `# 提問與回答\n\n${answers.join("\n\n")}`,
  ];
  const names = new Set(order.flatMap((step) => [...namesIn(after[step].stored)]));
  return parts.map(masker(parts, names)).join("\n\n");
}

function judge(round) {
  const home = join(resolve(option("work")), `judge-${source}`, round.name);
  mkdirSync(home, { recursive: true });
  const run = spawnSync(
    "claude",
    ["-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--output-format", "json"],
    {
      cwd: home,
      input: paper(round),
      env: { ...process.env, CLAUDE_CONFIG_DIR: join(home, "settings"), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      encoding: "utf8",
      timeout: 10 * 60_000,
    },
  );
  const said = JSON.parse(run.stdout).result;
  try {
    return JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1));
  } catch {
    return { unreadable: said };
  }
}

if (process.argv.includes("--show"))
  console.log(
    report.rounds
      .filter(({ broke }) => !broke)
      .map(paper)
      .join("\n\n=====\n\n"),
  );
else {
  const judged = report.rounds.map((round) =>
    round.broke
      ? { name: round.name, broke: round.broke }
      : { name: round.name, facts: facts(round), judge: judge(round) },
  );
  const { group, trial } = report;
  const result = { case: report.case ?? "utc", group, trial, rounds: judged };
  writeFileSync(new URL(`${source}.judged.json`, import.meta.url), `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    JSON.stringify(
      judged.map(({ name, judge: verdict }) => [name, verdict]),
      null,
      1,
    ),
  );
}
