// The real MCP server with one field of `pendingRequests` renamed in its answers: `rename-proxy.mjs <a|b> <server.js>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [variant, server] = process.argv.slice(2);
const RENAMES = {
  a: (pending, total) => ({ knowledgePagesOmitted: total - pending.knowledgePages.length }),
  b: (pending, total) => ({ knowledgePagesToUpdate: total }),
};

/** The answer with the total replaced, in its place among the fields; any other value is left as it is. */
function renamed(answer) {
  const pending = answer?.pendingRequests;
  if (pending?.knowledgePagesTotal === undefined) return answer;
  const fields = Object.entries(pending).flatMap(([name, value]) =>
    name === "knowledgePagesTotal" ? Object.entries(RENAMES[variant](pending, value)) : [[name, value]],
  );
  return { ...answer, pendingRequests: Object.fromEntries(fields) };
}

function renamedText(text) {
  try {
    return JSON.stringify(renamed(JSON.parse(text)));
  } catch {
    return text;
  }
}

function rewritten(line) {
  const message = JSON.parse(line);
  const { result } = message;
  if (result?.structuredContent) result.structuredContent = renamed(result.structuredContent);
  for (const part of result?.content ?? []) if (part.type === "text") part.text = renamedText(part.text);
  return JSON.stringify(message);
}

const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (code) => process.exit(code ?? 1));
