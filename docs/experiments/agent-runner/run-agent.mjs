// Runs one tested Agent: a fresh `claude -p` conversation in its own folder, with no user settings, memory, skills or
// MCP servers. It reaches Work Intelligence only through a copy of reading-budget-ab/client.mjs, staged outside the
// repository so the Agent's prompt never points at a folder that holds the gold answers.
//
// A run directory has an opaque name. Its scenario and arm live in the index the caller keeps, not in the prompt.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clearTimeout, setTimeout } from "node:timers";
import process from "node:process";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = resolve(HERE, "../../..");
const HARNESS = join(HERE, "../reading-budget-ab/harness.mjs");
const TOOLS = "Bash,Read,Write,Edit,Glob,Grep";
/** Variables that would hand the tested Agent this session's identity, address or extra guidance. */
const HIDDEN_ENVIRONMENT =
  /^(CLAUDE_CODE_USER_EMAIL|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_REMOTE_SESSION_ID|CLAUDE_CODE_(ADDITIONAL_DIRECTORIES_CLAUDE_MD|SYNC_PLUGINS|SYNC_SKILLS|CHILD_NOTES_DIR)|CLAUDE_ADDITIONAL_DIRECTORIES)$/;

/** Copies the client keeping its relative import, and returns its path. */
export function stageClient(runsRoot) {
  const client = join(runsRoot, "tool/a/b/c/client.mjs");
  if (existsSync(client)) return client;
  mkdirSync(dirname(client), { recursive: true });
  mkdirSync(join(runsRoot, "tool/scripts"), { recursive: true });
  copyFileSync(join(REPOSITORY, "scripts/main-module.mjs"), join(runsRoot, "tool/scripts/main-module.mjs"));
  copyFileSync(join(HERE, "../reading-budget-ab/client.mjs"), client);
  return client;
}

/** Starts the reading-budget broker for a run directory whose run.json is written. */
export async function startBroker(runDir) {
  spawn(process.execPath, [HARNESS, "broker", runDir], { detached: true, stdio: "ignore" }).unref();
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(join(runDir, "broker.ready"))) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("The broker did not start.");
}

/** Runs the Agent to its end and returns its usage. The transcript stays in the run directory's parent. */
export async function runAgent({ prompt, cwd, model, transcript, timeoutMs = 20 * 60_000 }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !HIDDEN_ENVIRONMENT.test(key)));
  const child = spawn(
    "claude",
    [
      ...["-p", "--model", model, "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands"],
      ...["--no-session-persistence", "--tools", TOOLS, "--allowedTools", TOOLS],
      ...["--add-dir", dirname(cwd), "--output-format", "stream-json", "--verbose"],
    ],
    { cwd, env, stdio: ["pipe", "pipe", "ignore"] },
  );
  child.stdout.pipe(createWriteStream(transcript));
  child.stdin.end(prompt);
  const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
  const exitCode = await new Promise((done) => child.on("close", done));
  clearTimeout(timer);
  return { exitCode, ...usageOf(transcript, model) };
}

export function transcriptEvents(transcript) {
  return readFileSync(transcript, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

/** The model is reported to the user, not written to a pushed file: here only whether it was the requested one alone. */
function usageOf(transcript, model) {
  const result = transcriptEvents(transcript).findLast((event) => event.type === "result");
  if (!result) return { finished: false };
  const usage = result.usage ?? {};
  return {
    finished: result.subtype === "success" && !result.is_error,
    onlyRequestedModel: Object.keys(result.modelUsage ?? {}).join() === model,
    turns: result.num_turns,
    inputTokens:
      (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    newInputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    costUsd: Number((result.total_cost_usd ?? 0).toFixed(4)),
  };
}

/**
 * Asks an independent reviewer, who has no tools and is told nothing about arms or runs, for a JSON array answer.
 * The caller shuffles its items and keeps the key.
 */
export function askReviewer({ prompt, model }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !HIDDEN_ENVIRONMENT.test(key)));
  const answer = spawnSync(
    "claude",
    [
      ...["-p", "--model", model, "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands"],
      ...["--no-session-persistence", "--tools", "", "--output-format", "json"],
    ],
    { cwd: "/", env, input: prompt, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  const text = JSON.parse(answer.stdout).result;
  return JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
}

/** Every tool input of a transcript that names something the Agent must not open. A hit voids the run. */
export function contamination(transcript) {
  const forbidden = /docs\/experiments|run\.json|log\.jsonl|wi\.sqlite|broker\.sock|index\.json|gold\.mjs|fixture\.mjs/;
  return transcriptEvents(transcript)
    .filter((event) => event.type === "assistant")
    .flatMap((event) => event.message?.content ?? [])
    .filter((block) => block.type === "tool_use")
    .map((block) => JSON.stringify(block.input))
    .filter((input) => forbidden.test(input));
}

/** Wilson score interval of a proportion, 95%. */
export function wilson(successes, total) {
  if (total === 0) return null;
  const z = 1.959964;
  const share = successes / total;
  const scale = 1 + z ** 2 / total;
  const middle = (share + z ** 2 / (2 * total)) / scale;
  const half = (z / scale) * Math.sqrt((share * (1 - share)) / total + z ** 2 / (4 * total ** 2));
  return [middle - half, middle + half].map((value) => Number(value.toFixed(3)));
}

/** Newcombe's 95% interval of the difference right − left between two independent proportions. */
export function differenceInterval([leftHits, leftTotal], [rightHits, rightTotal]) {
  const left = wilson(leftHits, leftTotal);
  const right = wilson(rightHits, rightTotal);
  const p1 = leftHits / leftTotal;
  const p2 = rightHits / rightTotal;
  const difference = p2 - p1;
  return [
    difference - Math.sqrt((p2 - right[0]) ** 2 + (left[1] - p1) ** 2),
    difference + Math.sqrt((right[1] - p2) ** 2 + (p1 - left[0]) ** 2),
  ].map((value) => Number(value.toFixed(3)));
}

export function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
