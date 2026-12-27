// Stands between a subject and the real MCP server on stdio, and what both proxies of this folder do to the contract.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const CONTRACT = "work-intelligence://agent/tool-contracts/work_finalize_session";
/** What the server answers for a contract it does not have. */
const NO_CONTRACT = "Unknown Work Intelligence operation contract.";

/** The message with the text of the finalize contract passed through `edit`, where the message is a read of it. */
export function withContract(message, edit) {
  for (const content of message.result?.contents ?? []) if (content.uri === CONTRACT) content.text = edit(content.text);
  return message;
}

export const hideContract = (message) => withContract(message, () => NO_CONTRACT);

/** Starts `server` and passes each message on; `heard` sees what the client sends, `edit` returns what it gets. */
export function relay(server, edit, heard = () => {}) {
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
  process.stdin.pipe(child.stdin);
  createInterface({ input: process.stdin }).on("line", (line) => heard(JSON.parse(line)));
  createInterface({ input: child.stdout }).on("line", (line) =>
    process.stdout.write(`${JSON.stringify(edit(JSON.parse(line)))}\n`),
  );
  child.on("exit", (exit) => process.exit(exit ?? 1));
}
