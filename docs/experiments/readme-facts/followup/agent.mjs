/* One conversation with Claude Code, and one with a judge. Shared by `rounds.mjs`, `judge.mjs` and `six/`. */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

const LIMIT = 15 * 60_000;

/** The environment of a home directory of its own. */
export function homeEnvironment(user) {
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
  return env;
}

/** Without the machine's paths, the link of the running conversation and the model's name. */
export const hide = (text, paths) =>
  Object.entries(paths)
    .reduce((shown, [name, path]) => (path ? shown.replaceAll(path, `<${name}>`) : shown), text)
    .replaceAll(/https:\/\/claude\.ai\/code\/session_\w+/g, "<session>")
    .replaceAll(/claude-(?:[a-z]+-)?\d[\w.-]*(?:\[1m\])?/g, "<model>")
    .replaceAll(/(?:Claude )?(?:Opus|Sonnet|Haiku|Fable) \d[\d.]*/g, "<model>");

/** `shown` takes out what must not be published. */
export async function converse({ project, env, tools, shown }, prompt, { id, resume }) {
  const started = Date.now();
  const child = spawn(
    "claude",
    [
      ...["-p", prompt, "--output-format", "stream-json", "--verbose"],
      ...[resume ? "--resume" : "--session-id", id],
      ...["--setting-sources", "user,project,local", "--allowedTools", tools.join(",")],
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
        input: JSON.parse(shown(JSON.stringify(part.input))),
        // The guide pages of the server are part of the product, not of the run.
        ...(part.name === "ReadMcpResourceTool" ? {} : { result: shown(text(results.get(part.id)?.content)) }),
        ...(results.get(part.id)?.is_error ? { error: true } : {}),
      })),
    answer: shown(result?.result ?? ""),
  };
}

/** A new conversation without tools that reads `paper` and answers with one JSON object. */
export function askJudge(home, paper) {
  mkdirSync(home, { recursive: true });
  const run = spawnSync(
    "claude",
    ["-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--output-format", "json"],
    {
      cwd: home,
      input: paper,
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
