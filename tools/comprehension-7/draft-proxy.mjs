// The real MCP server with the drafted wordings in place of the present ones, in its answers and in its contracts:
// `draft-proxy.mjs <server.js>`. Each draft is shorter than what it replaces.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const DRAFTS = {
  knowledgePagesCompleteness: "knowledgePagesUnchecked",
  "times not applied or unusual; compare startedAt and completedAt in work_get_session":
    "a time was dropped or is unusual: read both back with work_get_session",
};
const rewritten = (line) =>
  Object.entries(DRAFTS).reduce((text, [present, draft]) => text.replaceAll(present, draft), line);

const child = spawn(process.execPath, [process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (code) => process.exit(code ?? 1));
