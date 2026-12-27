// The real MCP server with the code `open_now` renamed in all it says, and its explanation of `unresolved` kept,
// taken out, or hidden with the whole finalize contract: `code-proxy.mjs <code> <kept|removed|hidden> <server.js>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [code, explanation, server] = process.argv.slice(2);
/** The part of the finalize contract that explains `unresolved`, from its first line to its last action. */
const EXPLANATION = /`unresolved`: ids you sent.*?with this sessionId, same list/g;

const CONTRACT = "work-intelligence://agent/tool-contracts/work_finalize_session";
/** What the server answers for a contract it does not have. */
const NO_CONTRACT = "Unknown Work Intelligence operation contract.";

/** The answer to a read of the finalize contract, without the contract; any other message as it is. */
function hidden(line) {
  const message = JSON.parse(line);
  const contents = message.result?.contents?.filter(({ uri }) => uri === CONTRACT) ?? [];
  for (const content of contents) content.text = NO_CONTRACT;
  return contents.length > 0 ? JSON.stringify(message) : line;
}

// A line is one JSON message, so a line break inside a text is an escape here and `.` runs over it.
const TREATMENTS = { kept: (line) => line, removed: (line) => line.replace(EXPLANATION, ""), hidden };
const rewritten = (line) => TREATMENTS[explanation](line).replaceAll("open_now", code);

const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (exit) => process.exit(exit ?? 1));
