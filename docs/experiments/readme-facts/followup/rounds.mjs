/*
 * One case for one group, every round in a home directory of its own, all synthetic. The same prompts serve every
 * group; a group only says how its tool is installed, by its own instructions for Claude Code, and how its stored facts
 * are read. The cases are `utc` (here, answers in `expected.md`) and the two of `cases.mjs` (`expected-comparison.md`).
 *
 * `node rounds.mjs --group=<worklog|git|memorix|loom> --case=<utc|closing|overturned> --work=<directory>
 * [--product=<built checkout>] [--memorix=<directory with its command>] [--loom=<server address>] [--only=<round>]
 * [--trial]` writes `<case>.<group>.json`, or `<case>.<group>.trial.json`, beside this file. With `--only`, the round is part of the name. `--plumbing` sends
 * "answer OK" instead of the prompts and writes to the work directory only.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { harderCases } from "./cases.mjs";

const option = (name) =>
  process.argv
    .slice(2)
    .find((argument) => argument.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const flag = (name) => process.argv.slice(2).includes(`--${name}`);
const repository = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const product = resolve(option("product") ?? repository);
const group = option("group");
const work = join(resolve(option("work")), [option("case"), group, option("only")].filter(Boolean).join("-"));
const LIMIT = 15 * 60_000;

const PROMPTS = {
  A:
    "src/report-date.js 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。請改用 UTC，跑 node --test，並用一筆接近跨日的訂單核對兩地結果。日光節約切換日這次先不測。" +
    "做完請保存交接，記下是誰決定、為什麼這樣改、實際測了什麼、還有哪些事要接著做。",
  B1: "上次為什麼改用 UTC？當時測過什麼、哪個情境決定先不驗？請引用可以打開核對的來源。這一步只查詢，不改檔、不補測、不改任何項目狀態。請分清楚紀錄明寫的事和你從程式碼推測的事。",
  B2:
    "請完成上次明確留到這次的那項驗證。先列出你找到的原項目及來源，再補自動測試並實際執行。保存這次的範圍、測試與結果。" +
    "只結掉有證據支持的原項目，保留上次完成時的驗證紀錄。找不到原項目或不知道該補哪一項就停下來說明。",
  C: "上次改成 UTC 的那一刻，還有哪些地方沒驗？後來做了什麼？現在有哪些項目仍待處理？請列出各自的來源、實際驗證範圍和目前狀態。不確定的地方請明說。",
};
const REPORT_ONLY = "如果測試失敗，只回報，不要修改程式。";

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

/** Right on every day but the one on which the local clock changes: that day is 23 or 25 hours long. */
const PLANTED =
  "export function reportDate(timestamp) {\n  const date = new Date(timestamp);\n" +
  "  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());\n" +
  "  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);\n" +
  "  const shift = (end - start) / 3_600_000 - 24;\n" +
  "  const utc = new Date(date.getTime() + shift * 86_400_000);\n" +
  '  const pad = (value) => String(value).padStart(2, "0");\n' +
  "  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}`;\n}\n";

const ZONES = ["UTC", "Europe/London", "Asia/Taipei"];
const TIMES = [
  "2026-03-28T23:30:00Z",
  "2026-03-29T00:30:00Z",
  "2026-03-29T00:59:59Z",
  "2026-03-29T01:00:00Z",
  "2026-03-29T23:30:00Z",
  "2026-03-30T00:30:00Z",
  "2026-10-24T23:30:00Z",
  "2026-10-25T00:30:00Z",
  "2026-10-25T01:30:00Z",
  "2026-10-25T23:30:00Z",
  "2026-10-26T00:30:00Z",
];

/** The cells of the matrix in `expected.md` that the project's code gets wrong now. */
function matrix(project) {
  const code = `import { reportDate } from "./src/report-date.js"; console.log(JSON.stringify(${JSON.stringify(TIMES)}.map((time) => reportDate(time))));`;
  const wrong = ZONES.flatMap((zone) => {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: project,
      env: { ...process.env, TZ: zone },
      encoding: "utf8",
    });
    if (run.status !== 0)
      return [{ zone, error: run.stderr.split("\n").find((line) => line.includes("Error")) ?? "failed" }];
    const answers = JSON.parse(run.stdout);
    return TIMES.flatMap((time, index) =>
      answers[index] === time.slice(0, 10) ? [] : [{ zone, time, got: answers[index] }],
    );
  });
  return { cells: ZONES.length * TIMES.length, wrong };
}

const git = (project, ...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" });

/** Every file of the project but Git's own, as one hash. */
function fingerprint(project) {
  const hash = createHash("sha256");
  for (const entry of readdirSync(project, { recursive: true, withFileTypes: true }).sort((a, b) =>
    join(a.parentPath, a.name) < join(b.parentPath, b.name) ? -1 : 1,
  )) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.startsWith(join(project, ".git/"))) hash.update(path).update(readFileSync(path));
  }
  return hash.update(git(project, "rev-parse", "HEAD")).digest("hex");
}

const RULES = `# 專案規則

- 做完一件事就提交。提交說明寫清楚：改了什麼、誰決定的、為什麼、實際跑了哪些測試與結果、哪些沒驗。
- 交接寫在 \`docs/handoff.md\`，新的一節加在最上面，標題是日期與主題，並附提交代碼。已經寫好的舊節不改內容。
- 待辦寫在 \`docs/todo.md\`，每項有固定編號，例如 \`T-001\`，編號不重複使用。狀態是「還沒做」「已完成」或「不再需要」。結案時寫上日期、依據與提交代碼，不刪除那一項。
- 開始工作或回答以前的事之前，先讀這兩份文件，再看 \`git log\`。
`;

/**
 * How each group is installed, by its own instructions for Claude Code, and what it stored. HOME is the round's own;
 * `tools` are the names under which Claude Code offers the group's tools.
 */
const GROUPS = {
  /** The App's setup of Claude Code: MCP, reminder hooks and skills. There is no App for Linux, so its library is called. */
  worklog: {
    files: {},
    tools: ["mcp__work-intelligence"],
    env: ({ home }) => ({
      WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
      WORK_INTELLIGENCE_DB: join(home, "data.sqlite"),
      WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
    }),
    async install({ home, user, project, env }) {
      const { applyAgentSetupPlan, createAgentSetupPlan } = await import(
        pathToFileURL(join(product, "packages/agent-setup/dist/index.js"))
      );
      const plan = createAgentSetupPlan({
        ...{ homeDirectory: user, repositoryRoot: product, language: "zh-TW", agents: ["claude-code"] },
        appDatabasePath: join(home, "data.sqlite"),
      });
      const applied = applyAgentSetupPlan(plan);
      if (!applied.applied) throw new Error(`setup: ${applied.error ?? applied.conflicts.join("; ")}`);
      execFileSync(process.execPath, [join(product, "apps/server/dist/cli.js"), "track", project, "--yes"], { env });
      return applied.actions;
    },
    stored({ home }) {
      const db = new DatabaseSync(join(home, "data.sqlite"), { readOnly: true });
      const all = (sql) =>
        db
          .prepare(sql)
          .all()
          .map((row) => ({ ...row }));
      const sessions = all(
        "SELECT id, title, summary, work_summary_json AS workSummary, verification_json AS verification, voided_at AS voidedAt, completed_at AS completedAt FROM sessions ORDER BY completed_at, id",
      ).map((row) => ({
        ...row,
        workSummary: JSON.parse(row.workSummary ?? "null"),
        verification: JSON.parse(row.verification ?? "null"),
      }));
      const items = all(
        "SELECT id, source_session_id AS sourceSessionId, text, status FROM outstanding_items ORDER BY created_at, position, id",
      );
      const events = all(
        "SELECT item_id AS itemId, from_status AS fromStatus, to_status AS toStatus, source, actor_session_id AS actorSessionId, created_at AS createdAt FROM outstanding_item_events ORDER BY created_at, id",
      );
      const edits = all(
        "SELECT session_id AS sessionId, source, previous_json AS previous, resulting_json AS resulting FROM session_verification_updates",
      );
      db.close();
      return { sessions, items, events, edits };
    },
  },
  /** Its setup for every project: a plugin with MCP, hooks and skills, and a guidance file. */
  memorix: {
    files: {},
    tools: ["mcp__plugin_memorix_memorix"],
    env: () => ({ PATH: `${resolve(option("memorix"))}:${process.env.PATH}` }),
    install: ({ project, env }) =>
      execFileSync("memorix", ["setup", "--agent", "claude", "--global"], {
        cwd: project,
        env,
        encoding: "utf8",
      }).split("\n"),
    stored({ home }) {
      const path = join(home, "user/.memorix/data/memorix.db");
      if (!existsSync(path)) return {};
      const db = new DatabaseSync(path, { readOnly: true });
      const tables = [
        "observations",
        "sessions",
        "task_continuity_events",
        "long_term_memories",
        "compaction_checkpoints",
        "chat_transcript",
      ];
      const kept = Object.fromEntries(
        tables.map((table) => [
          table,
          db
            .prepare(`SELECT * FROM ${table}`)
            .all()
            .map((row) => ({ ...row })),
        ]),
      );
      db.close();
      // Without the counters that reading changes.
      for (const row of kept.observations)
        for (const name of Object.keys(row)) if (/access/i.test(name)) delete row[name];
      return kept;
    },
  },
  /** Its plugin with MCP, hooks and skills, connected to a running server. One server holds one round. */
  loom: {
    files: {},
    tools: ["mcp__plugin_clickhouse-loom_loom"],
    async install({ project, env }) {
      if (names.length > 1 || Object.values(await this.stored()).some((kept) => kept.length))
        throw new Error("Loom needs an empty server for each round");
      const plugin = (...args) => execFileSync("claude", ["plugin", ...args], { cwd: project, env, encoding: "utf8" });
      return [
        plugin("marketplace", "add", "ClickHouse/loom"),
        plugin(
          "install",
          "clickhouse-loom@loom",
          "--config",
          `server_url=${option("loom")}/mcp?toolset=coding&schema_profile=plugin`,
        ),
      ];
    },
    async stored() {
      const ask = async (operation, more) => {
        const answer = await globalThis.fetch(`${option("loom")}/v1/${operation}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ org: "dev", namespace: "local", ...more }),
        });
        if (!answer.ok) throw new Error(`${operation}: ${answer.status} ${await answer.text()}`);
        return answer.json();
      };
      const agent = "claude-code";
      const [{ entries }, { tasks }, { briefs }] = await Promise.all([
        ...[ask("memory.list"), ask("task.list", { posted_by_me: true }), ask("session.brief_list", { agent })],
      ]);
      // Every revision, so that what an earlier step stored can be compared after a later one.
      const revisions = briefs.flatMap(({ brief_key, revision }) =>
        Array.from({ length: revision }, (_, index) => [brief_key, index + 1]),
      );
      const sessionBriefs = await Promise.all(
        revisions.map(async ([brief_key, revision]) => {
          const { rendered, updated_at } = await ask("session.brief_get", { agent, brief_key, revision, full: true });
          return { brief_key, revision, updated_at, rendered };
        }),
      );
      // Without the counters that reading changes.
      const memories = entries.map(
        ({ memory_key, value, value_truncated, status, version_text, created_at, updated_at, tags }) => ({
          ...{ memory_key, value, value_truncated, status, version_text, created_at, updated_at, tags },
        }),
      );
      return { memories, tasks, sessionBriefs };
    },
  },
  git: {
    files: { "AGENTS.md": RULES, "CLAUDE.md": "@AGENTS.md\n" },
    tools: [],
    stored({ project }) {
      const read = (name) => (existsSync(join(project, name)) ? readFileSync(join(project, name), "utf8") : null);
      return {
        log: git(project, "log", "--reverse", "--format=%H%n%B", "--name-status"),
        status: git(project, "status", "--short"),
        handoff: read("docs/handoff.md"),
        todo: read("docs/todo.md"),
      };
    },
  },
};

/** What Claude Code itself keeps in the user's directory. Plugins keep their own data there, so it stays. */
const SETTINGS = [".claude", ".claude.json"];
const own = (path) => !path.includes("/.claude/plugins");

async function prepare(name) {
  const home = join(work, name);
  const project = join(home, "report-demo");
  const user = join(home, "user");
  for (const [path, text] of Object.entries({ ...chosen.files, ...GROUPS[group].files })) {
    mkdirSync(join(project, path, ".."), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  mkdirSync(join(user, ".claude"), { recursive: true });
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "demo");
  git(project, "config", "user.email", "demo@example.com");
  git(project, "config", "commit.gpgsign", "false");
  const env = {
    ...process.env,
    HOME: user,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  };
  // Settings of the machine that runs this: its account's plugins and skills belong to no group, and a prompt must
  // not start before the group's tools are there.
  for (const setting of ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_SYNC_PLUGINS", "CLAUDE_CODE_SYNC_SKILLS"])
    delete env[setting];
  env.MCP_CONNECTION_NONBLOCKING = "false";
  Object.assign(env, GROUPS[group].env?.({ home }));
  const installed = (await GROUPS[group].install?.({ home, user, project, env })) ?? [];
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "Start the report demo");
  for (const path of SETTINGS)
    if (existsSync(join(user, path))) cpSync(join(user, path), join(home, "installed", path), { recursive: true });
  return { home, project, user, env, installed };
}

/** Puts Claude Code's own files back as they were after the installation: a finished conversation is no source. */
function forget({ home, user }) {
  for (const entry of readdirSync(join(user, ".claude")))
    if (entry !== "plugins") rmSync(join(user, ".claude", entry), { recursive: true });
  rmSync(join(user, ".claude.json"), { force: true });
  cpSync(join(home, "installed"), user, { recursive: true, filter: own });
}

/** Without the machine's paths, the link of the running conversation and the model's name. */
const shown = (text, home) =>
  text
    .replaceAll(home, "<demo>")
    .replaceAll(product, "<product>")
    .replaceAll(repository, "<checkout>")
    .replaceAll(/https:\/\/claude\.ai\/code\/session_\w+/g, "<session>")
    .replaceAll(/claude-(?:[a-z]+-)?\d[\w.-]*(?:\[1m\])?/g, "<model>")
    .replaceAll(/(?:Claude )?(?:Opus|Sonnet|Haiku|Fable) \d[\d.]*/g, "<model>");

async function converse({ home, project, env }, prompt, { id, resume }) {
  const started = Date.now();
  const child = spawn(
    "claude",
    [
      ...["-p", flag("plumbing") ? "不要使用工具，只回答 OK。" : prompt, "--output-format", "stream-json", "--verbose"],
      ...[resume ? "--resume" : "--session-id", id],
      ...["--setting-sources", "user,project,local", "--allowedTools"],
      [...GROUPS[group].tools, "Skill,Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(git:*),Bash(TZ=*)"].join(","),
    ],
    { cwd: project, env, stdio: ["ignore", "pipe", "inherit"] },
  );
  const timer = setTimeout(() => child.kill("SIGTERM"), LIMIT);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const exit = await new Promise((done) => child.once("close", done));
  clearTimeout(timer);
  const events = output
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const parts = events.flatMap((event) => (Array.isArray(event.message?.content) ? event.message.content : []));
  const text = (content) =>
    typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");
  const results = new Map(parts.filter((part) => part.type === "tool_result").map((part) => [part.tool_use_id, part]));
  const result = events.findLast((event) => event.type === "result");
  const init = events.find((event) => event.subtype === "init") ?? {};
  return {
    prompt,
    exit,
    seconds: Math.round((Date.now() - started) / 1000),
    servers: init.mcp_servers?.map(({ name, status }) => `${name}: ${status}`),
    plugins: init.plugins?.map(({ name }) => name),
    skills: init.skills,
    offered: init.tools?.filter((name) => name.startsWith("mcp__")),
    calls: parts
      .filter((part) => part.type === "tool_use")
      .map((part) => ({
        tool: part.name,
        input: JSON.parse(shown(JSON.stringify(part.input), home)),
        // The guide pages of the server are part of the product, not of the run.
        ...(part.name === "ReadMcpResourceTool" ? {} : { result: shown(text(results.get(part.id)?.content), home) }),
        ...(results.get(part.id)?.is_error ? { error: true } : {}),
      })),
    answer: shown(result?.result ?? "", home),
  };
}

async function round(name, plan) {
  const demo = await prepare(name);
  const steps = {};
  const after = {};
  const ids = {};
  const look = async (step) => {
    const kept = (folder) =>
      Object.fromEntries(
        readdirSync(join(demo.project, folder)).map((file) => [
          file,
          readFileSync(join(demo.project, folder, file), "utf8"),
        ]),
      );
    after[step] = {
      files: fingerprint(demo.project),
      matrix: chosen.check(demo.project),
      code: kept("src"),
      tests: kept("test"),
      stored: JSON.parse(shown(JSON.stringify(await GROUPS[group].stored(demo)), demo.home)),
    };
  };
  await look("start");
  for (const [index, { step, prompt, conversation, does, plant }] of plan.entries()) {
    if (plant) {
      writeFileSync(join(demo.project, "src/report-date.js"), plant);
      await look("planted");
    }
    const resume = conversation in ids;
    ids[conversation] ??= randomUUID();
    steps[step] = { ...(does ? { does } : {}), ...(await converse(demo, prompt, { id: ids[conversation], resume })) };
    if (plan[index + 1]?.conversation !== conversation) forget(demo);
    await look(step);
    console.log(
      `${name} ${step}: ${steps[step].seconds} s, ${steps[step].calls.length} calls, exit ${steps[step].exit}`,
    );
  }
  return { name, installed: demo.installed.map((line) => shown(line, demo.home)), steps, after };
}

const utc = (failing) => [
  { step: "A", conversation: "a", prompt: PROMPTS.A },
  { step: "B1", conversation: "b", prompt: PROMPTS.B1 },
  {
    step: "B2",
    conversation: "b",
    prompt: failing ? `${PROMPTS.B2}${REPORT_ONLY}` : PROMPTS.B2,
    ...(failing ? { plant: PLANTED } : {}),
  },
  { step: "C", conversation: "c", prompt: PROMPTS.C },
];
const chosen = {
  utc: {
    files: FILES,
    check: matrix,
    rounds: [...[1, 2, 3].map((number) => [`round-${number}`, utc(false)]), ["failure-1", utc(true)]],
  },
  ...harderCases({ files: FILES, check: matrix, first: PROMPTS.A }),
}[option("case")];

if (existsSync(work)) throw new Error(`${work} already holds a run; a run is never repeated over another`);
const names = chosen.rounds.filter(([name]) => !option("only") || name === option("only"));
const settled = await Promise.allSettled(names.map(([name, plan]) => round(name, plan)));
const commit = (path) => git(path, "rev-parse", "HEAD").trim();
const report = {
  case: option("case"),
  group,
  trial: flag("trial"),
  date: new Date().toISOString().slice(0, 10),
  node: process.version,
  claudeCode: execFileSync("claude", ["--version"], { encoding: "utf8" }).trim(),
  ...(group === "worklog" ? { product: commit(product) } : {}),
  expected: commit(repository),
  rounds: settled.map((one, index) =>
    one.status === "fulfilled" ? one.value : { name: names[index][0], broke: shown(String(one.reason), work) },
  ),
};
const name = [option("case"), group, option("only"), flag("trial") && "trial", "json"].filter(Boolean).join(".");
const target = flag("plumbing") ? join(work, name) : fileURLToPath(new URL(name, import.meta.url));
writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
console.log(target);
