// The real MCP server with the code `open_now` renamed in all it says, and its explanation of `unresolved` kept or
// taken out: `code-proxy.mjs <code> <kept|removed> <server.js>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [code, explanation, server] = process.argv.slice(2);
/** The part of the finalize contract that explains `unresolved`, from its first line to its last action. */
const EXPLANATION = /`unresolved`: ids you sent.*?with this sessionId, same list/g;

// A line is one JSON message, so a line break inside a text is an escape here and `.` runs over it.
const rewritten = (line) =>
  (explanation === "removed" ? line.replace(EXPLANATION, "") : line).replaceAll("open_now", code);

const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (exit) => process.exit(exit ?? 1));
