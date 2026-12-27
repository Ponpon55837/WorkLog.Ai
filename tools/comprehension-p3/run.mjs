// Runs fresh agents against the built MCP server of a tree and grades them:
//   node run.mjs <pilot|rest> <newTree> <baseTree> <worlds> <raw> <results.jsonl>
// <worlds>/a and <worlds>/b hold what seed.ts wrote with the new and the base tree. Finished trials are not run again.
import console from "node:console";
import process from "node:process";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GRADERS, scenarioFolder } from "./grade.mjs";
import { TASKS } from "./tasks.mjs";

const [phase, newTree, baseTree, worlds, raw, results] = process.argv.slice(2);
const MODELS = ["haiku", "sonnet", "opus"];
const VERSIONS = {
  new: { tree: newTree, worlds: join(worlds, "a"), questions: Object.keys(TASKS) },
  base: { tree: baseTree, worlds: join(worlds, "b"), questions: ["q2a", "q3", "q4"] },
};
const REPEATS = 5;
const AT_ONCE = 4;
const TOOLS = "ListMcpResourcesTool,ReadMcpResourceTool";
/** Settings of the session that runs this, which a subject must not inherit. */
const NOT_INHERITED =
  /^(CLAUDE_CODE_(ADDITIONAL_DIRECTORIES_CLAUDE_MD|SESSION_ID|REMOTE_SESSION_ID|MESSAGING_SOCKET|MESSAGING_TOKEN|CHILD_SESSION)|CLAUDE_ADDITIONAL_DIRECTORIES|CLAUDE_EFFORT)$/;

const trials = Object.entries(VERSIONS)
  .flatMap(([version, { questions }]) =>
    questions.flatMap((question) =>
      MODELS.flatMap((model) =>
        Array.from({ length: REPEATS }, (_, repeat) => ({
          id: `${version}-${question}-${model}-${repeat + 1}`,
          version,
          question,
          model,
          repeat: repeat + 1,
        })),
      ),
    ),
  )
  .filter((trial) => (phase === "pilot" ? trial.repeat === 1 : trial.repeat > 1))
  // The cap on subjects leaves the one question added beyond the asked ones four runs a model.
  .filter((trial) => trial.question !== "q9" || trial.repeat <= 4)
  // A fixed shuffle: by the hash of the id.
  .map((trial) => [createHash("sha256").update(trial.id).digest("hex"), trial])
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, trial]) => trial);

const done = new Set(
  existsSync(results)
    ? readFileSync(results, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).id)
    : [],
);

/** The events of a stream-json output; a line that is not JSON is skipped. */
function events(stdout) {
  return stdout.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

/** Files one message part under its call: the request opens it, the result completes it. */
function addPart(calls, part) {
  if (part.type === "tool_use") {
    const mcp = part.name.startsWith("mcp__");
    calls.set(part.id, {
      tool: mcp ? part.name.split("__").at(-1) : part.name,
      op: mcp ? part.input.operation : part.input.uri,
      args: part.input.arguments,
      text: "",
      error: false,
    });
  }
  if (part.type === "tool_result" && calls.has(part.tool_use_id)) {
    const call = calls.get(part.tool_use_id);
    call.text = Array.isArray(part.content)
      ? part.content.map((piece) => piece.text ?? "").join("")
      : String(part.content ?? "");
    call.error = part.is_error === true;
  }
}

function transcript(stdout) {
  const calls = new Map();
  const all = events(stdout);
  const init = all.find((event) => event.type === "system" && event.subtype === "init");
  const result = all.findLast((event) => event.type === "result");
  for (const { message } of all)
    for (const part of Array.isArray(message?.content) ? message.content : []) addPart(calls, part);
  return {
    model: init?.model ?? "",
    ended: result?.subtype ?? "",
    answer: result?.result ?? "",
    calls: [...calls.values()],
  };
}

function runTrial({ id, version, question, model }) {
  const { tree, worlds: from } = VERSIONS[version];
  const scenario = join(from, scenarioFolder(question));
  const scratch = join(raw, scenarioFolder(id));
  mkdirSync(scratch, { recursive: true });
  cpSync(join(scenario, "seed.sqlite"), join(scratch, "db.sqlite"));
  const config = join(scratch, "mcp.json");
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: {
        "work-intelligence": {
          type: "stdio",
          command: process.execPath,
          args: [join(tree, "apps/mcp/dist/index.js")],
          env: { WORK_INTELLIGENCE_DB: join(scratch, "db.sqlite"), WORK_INTELLIGENCE_CONFIG_DIR: scratch },
        },
      },
    }),
  );
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !NOT_INHERITED.test(name)));
  const child = spawn(
    "claude",
    ["-p", "--model", model, "--tools", TOOLS, "--mcp-config", config, "--strict-mcp-config"].concat(
      ["--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"],
      ["--allowedTools", `mcp__work-intelligence,${TOOLS}`, "--max-budget-usd", "3"],
      ["--output-format", "stream-json", "--verbose"],
    ),
    { cwd: join(scenario, "cedar-shop"), env: { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }, timeout: 600_000 },
  );
  child.stdin.end(TASKS[question]);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr, scratch })));
}

const queue = trials.filter((trial) => !done.has(trial.id));
console.log(`${queue.length} trials to run`);
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let trial = queue.shift(); trial; trial = queue.shift()) {
      const { code, stdout, stderr, scratch } = await runTrial(trial);
      writeFileSync(join(scratch, "stream.jsonl"), stdout);
      const run = transcript(stdout);
      const record = {
        ...trial,
        served: run.model,
        ended: run.ended,
        exit: code,
        verdict: run.ended === "success" ? GRADERS[trial.question](run) : "error",
        calls: run.calls.length,
        characters: run.calls.reduce((sum, call) => sum + call.text.length, 0),
        operations: run.calls.map((call) => `${call.tool} ${call.op ?? ""}${call.error ? " (error)" : ""}`.trim()),
        answer: run.answer,
        ...(run.ended === "success" ? {} : { stderr: stderr.slice(-500) }),
      };
      appendFileSync(results, `${JSON.stringify(record)}\n`);
      console.log(record.id, record.verdict, record.calls, record.characters);
    }
  }),
);
