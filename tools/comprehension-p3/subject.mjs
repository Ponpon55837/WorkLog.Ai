// Runs one fresh agent on a scenario's synthetic database and returns what it did.
import console from "node:console";
import process from "node:process";
import { spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scenarioFolder } from "./grade.mjs";

const AT_ONCE = 4;
const TOOLS = "ListMcpResourcesTool,ReadMcpResourceTool";
/** Settings of the session that runs this, which a subject must not inherit. */
const NOT_INHERITED =
  /^(CLAUDE_CODE_(ADDITIONAL_DIRECTORIES_CLAUDE_MD|SESSION_ID|REMOTE_SESSION_ID|MESSAGING_SOCKET|MESSAGING_TOKEN|CHILD_SESSION)|CLAUDE_ADDITIONAL_DIRECTORIES|CLAUDE_EFFORT)$/;

/** The environment a subject starts in. */
export function subjectEnv() {
  const kept = Object.entries(process.env).filter(([name]) => !NOT_INHERITED.test(name));
  return { ...Object.fromEntries(kept), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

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

export function transcript(stdout) {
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

/** `server` is the command line after `node` that starts the MCP server over stdio; `folder` is where the subject
 * starts, the project's own unless given. */
function runSubject({ scenario, folder = join(scenario, "cedar-shop"), server, prompt, model, id, raw }) {
  const scratch = join(raw, scenarioFolder(id));
  // The write-ahead log a stopped run left would be read into the fresh copy.
  rmSync(scratch, { recursive: true, force: true });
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
          args: server,
          env: { WORK_INTELLIGENCE_DB: join(scratch, "db.sqlite"), WORK_INTELLIGENCE_CONFIG_DIR: scratch },
        },
      },
    }),
  );
  const child = spawn(
    "claude",
    ["-p", "--model", model, "--tools", TOOLS, "--mcp-config", config, "--strict-mcp-config"].concat(
      ["--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"],
      ["--allowedTools", `mcp__work-intelligence,${TOOLS}`, "--max-budget-usd", "3"],
      ["--output-format", "stream-json", "--verbose"],
    ),
    { cwd: folder, env: subjectEnv(), timeout: 600_000 },
  );
  child.stdin.end(prompt);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr, scratch })));
}

/** Runs the trials that `results` does not hold yet, a few at a time, and appends one record each. A grader gets the
 * run and what `subjectOf` said of the subject. */
export async function runTrials({ trials, results, raw, subjectOf, graders }) {
  const done = new Set(
    existsSync(results)
      ? readFileSync(results, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line).id)
      : [],
  );
  const queue = trials.filter((trial) => !done.has(trial.id));
  console.log(`${queue.length} trials to run`);
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let trial = queue.shift(); trial; trial = queue.shift()) {
        const subject = subjectOf(trial);
        const { code, stdout, stderr, scratch } = await runSubject({ ...subject, ...trial, raw });
        writeFileSync(join(scratch, "stream.jsonl"), stdout);
        const run = transcript(stdout);
        const record = {
          ...trial,
          served: run.model,
          ended: run.ended,
          exit: code,
          verdict: run.ended === "success" ? graders[trial.question](run, subject) : "error",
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
}
