// A fresh `claude -p` agent beside one MCP server, and what it did.
import process from "node:process";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const TOOLS = "ListMcpResourcesTool,ReadMcpResourceTool,Read,Grep,Glob";
/** Settings of the session that runs this, which a subject must not inherit. */
const NOT_INHERITED =
  /^(CLAUDE_CODE_(ADDITIONAL_DIRECTORIES_CLAUDE_MD|SESSION_ID|REMOTE_SESSION_ID|MESSAGING_SOCKET|MESSAGING_TOKEN|CHILD_SESSION)|CLAUDE_ADDITIONAL_DIRECTORIES|CLAUDE_EFFORT)$/;

const jsonLines = (text) =>
  text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

function environment() {
  const kept = Object.entries(process.env).filter(([name]) => !NOT_INHERITED.test(name));
  return { ...Object.fromEntries(kept), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

/** The events of one agent in the project `root`, whose Work Intelligence is `server` over `database`. */
export function answerOf({ scratch, root, database, model, prompt, server }) {
  const config = join(scratch, "mcp.json");
  const env = { WORK_INTELLIGENCE_DB: database, WORK_INTELLIGENCE_CONFIG_DIR: scratch };
  const command = { type: "stdio", command: process.execPath, args: server, env };
  writeFileSync(config, JSON.stringify({ mcpServers: { "work-intelligence": command } }));
  const child = spawn(
    "claude",
    ["-p", "--model", model, "--tools", TOOLS, "--mcp-config", config, "--strict-mcp-config"].concat(
      ["--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"],
      ["--allowedTools", `mcp__work-intelligence,${TOOLS}`, "--max-budget-usd", "3"],
      ["--output-format", "stream-json", "--verbose"],
    ),
    { cwd: root, env: environment(), timeout: 600_000 },
  );
  child.stdin.end(prompt);
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.resume();
  return new Promise((done) => child.on("close", () => done(jsonLines(stdout))));
}

export const toolUses = (events) =>
  events.flatMap(({ message }) => (message?.content ?? []).filter?.(({ type }) => type === "tool_use") ?? []);
