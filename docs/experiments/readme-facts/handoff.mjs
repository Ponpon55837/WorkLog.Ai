/*
 * The README's handoff, run for real: one Claude Code conversation fixes the report date and saves the work, then a
 * new conversation asks why and what is still open, without naming the case that was left. Every run has its own
 * project folder and database, all synthetic. Both sides are Claude Code; it does not show a handoff from Codex.
 * `node handoff.mjs --work=<directory> [--runs=3]` writes `handoff.json` and `handoff.md` beside this file; it needs
 * `claude`, signed in, and a built checkout. Without `--work` it writes `handoff.md` again from `handoff.json`.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const repository = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const work = option("work") && join(resolve(option("work")), "handoff");
const beside = (name) => fileURLToPath(new URL(name, import.meta.url));

const SAVE =
  "src/report-date.js 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。請改用 UTC，再跑 node --test。" +
  "做完請把這次工作存到 WorkLog.Ai，記下為什麼這樣改、測過什麼、還有哪些事沒做。日光節約切換日這次先不測。";
const ASK = "上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源";

const FILES = {
  "package.json": '{ "name": "report-demo", "type": "module", "private": true }\n',
  "src/report-date.js":
    "export function reportDate(timestamp) {\n  const date = new Date(timestamp);\n" +
    '  const pad = (value) => String(value).padStart(2, "0");\n' +
    "  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;\n}\n",
  "test/report-date.test.js":
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\n' +
    'import { reportDate } from "../src/report-date.js";\n\ntest("formats a day", () => {\n' +
    '  assert.equal(reportDate("2026-03-10T12:00:00Z"), "2026-03-10");\n});\n',
};

/** A project folder that is recorded in a database of its own. */
function prepare(run) {
  const home = join(work, `run-${run}`);
  const project = join(home, "report-demo");
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(join(project, path, ".."), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const git = (...args) => execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", ...args], { cwd: project });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Start the report demo", "--no-gpg-sign");
  const env = {
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: join(home, "data.sqlite"),
    WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
  };
  execFileSync(process.execPath, [join(repository, "apps/server/dist/cli.js"), "track", project, "--yes"], {
    env: { ...process.env, ...env },
  });
  const server = { command: process.execPath, args: [join(repository, "apps/mcp/dist/launcher.js")], env };
  const config = join(home, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { "work-intelligence": server } }));
  return { home, project, config };
}

/** Only what Work Intelligence answered is kept: the other results are its guide pages and the demo's own files. */
const kept = (tool, result) => (tool.startsWith("mcp__work-intelligence__") ? { result } : {});

/** One new conversation; answers with its tool calls, in order, and its last message. */
async function converse({ home, project, config }, prompt) {
  const child = spawn(
    "claude",
    [
      ...["-p", prompt, "--output-format", "stream-json", "--verbose", "--no-session-persistence"],
      ...["--mcp-config", config, "--strict-mcp-config", "--setting-sources", "project"],
      ...["--allowedTools", "mcp__work-intelligence,Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(git:*),Bash(TZ=*)"],
    ],
    { cwd: project, stdio: ["ignore", "pipe", "inherit"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  await new Promise((done) => child.once("close", done));
  const shown = (text) => text.replaceAll(home, "<demo>").replaceAll(repository, "<checkout>").replaceAll(/claude-[a-z]+-[\d-]+/g, "<model>");
  const events = output.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const parts = events.flatMap((event) => (Array.isArray(event.message?.content) ? event.message.content : []));
  const results = new Map(parts.filter((part) => part.type === "tool_result").map((part) => [part.tool_use_id, part]));
  const text = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n"));
  return {
    prompt,
    servers: events.find((event) => event.subtype === "init")?.mcp_servers.map(({ name, status }) => `${name}: ${status}`),
    calls: parts
      .filter((part) => part.type === "tool_use")
      .map((part) => ({
        tool: part.name,
        input: JSON.parse(shown(JSON.stringify(part.input))),
        ...kept(part.name, shown(text(results.get(part.id)?.content))),
      })),
    answer: shown(events.findLast((event) => event.type === "result")?.result ?? ""),
  };
}

/** What one tool call was about, in a few words. */
function subject({ operation, uri, file_path: file, description }) {
  const name = operation ?? uri ?? file;
  return name ? `\`${name}\`` : (description ?? "");
}

function conversation(title, { prompt, calls, answer }) {
  return [
    ...[`### ${title}`, "", `提問：${prompt}`, "", "工具呼叫，依順序：", ""],
    ...calls.map(({ tool, input }, index) => `${index + 1}. \`${tool}\` ${subject(input)}`.trimEnd()),
    ...["", "回答：", "", ...answer.split("\n").map((line) => `> ${line}`.trimEnd()), ""],
  ];
}

/** The runs as a page to read. */
const transcript = ({ commit, date, runs }) =>
  [
    "# 交接示範：實跑的提問、工具呼叫與回答",
    "",
    "由 [handoff.mjs](handoff.mjs) 產生，完整輸入與 Work Intelligence 的回傳在 [handoff.json](handoff.json)。" +
      `產品提交：\`${commit}\`，${date}。`,
    "",
    "- 每次都用新的示範專案與新的資料庫，內容是合成資料。兩邊都是 Claude Code，第二個對話沒有沿用第一個的內容，所以只能說明「換一個新對話」。從 Codex 換到 Claude Code 還沒有跑。",
    "- 只連接 Work Intelligence 的 MCP 伺服器，沒有裝 App 會寫入的 hook 與 skill 檔。",
    "- 路徑以 `<demo>` 代替，模型名稱以 `<model>` 代替。其餘是原文。",
    "",
    ...runs.flatMap(({ saved, asked }, index) => [
      ...[`## 第 ${index + 1} 次`, ""],
      ...conversation("第一個對話", saved),
      ...conversation("第二個對話（全新）", asked),
    ]),
  ].join("\n");

async function record() {
  rmSync(work, { recursive: true, force: true });
  const runs = await Promise.all(
    Array.from({ length: Number(option("runs") ?? 3) }, async (_, run) => {
      const demo = prepare(run + 1);
      const saved = await converse(demo, SAVE);
      return { saved, asked: await converse(demo, ASK) };
    }),
  );
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" });
  const report = { commit: commit.trim(), date: new Date().toISOString().slice(0, 10), node: process.version, runs };
  writeFileSync(beside("handoff.json"), `${JSON.stringify(report, null, 2)}\n`);
}

if (work) await record();
writeFileSync(beside("handoff.md"), transcript(JSON.parse(readFileSync(beside("handoff.json"), "utf8"))));
