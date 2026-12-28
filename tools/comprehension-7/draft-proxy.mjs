// The real MCP server with one draft in its answers and contracts: `draft-proxy.mjs <a|b> <server.js>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { BEHIND } from "./worlds.mjs";

const [draft, server] = process.argv.slice(2);

/** Draft a: shorter wordings in place of the present ones. */
const WORDINGS = {
  knowledgePagesCompleteness: "knowledgePagesUnchecked",
  "times not applied or unusual; compare startedAt and completedAt in work_get_session":
    "a time was dropped or is unusual: read both back with work_get_session",
};
const reworded = (line) =>
  Object.entries(WORDINGS).reduce((text, [present, shorter]) => text.replaceAll(present, shorter), line);

/** Draft b, of a context: the page it had no room for is counted in `omitted`, as the other lists' are. */
const LEFT_OUT = { section: "knowledgePages", count: 1, readWith: "work_get_knowledge_page_context", ids: [BEHIND] };
const counted = (context) => ({ ...context, omitted: [...(context.omitted ?? []), LEFT_OUT] });

/** Draft b, of a finalize receipt: the code of the warning, as the metadata receipt gives it, in place of the count. */
function coded({ counts: { timestampWarnings, ...counts } = {}, ...receipt }) {
  const codes = timestampWarnings ? { timestampWarnings: ["started_after_completed"] } : {};
  return { ...receipt, ...codes, ...(Object.keys(counts).length > 0 ? { counts } : {}) };
}

const CHANGES = { context: counted, finalized: coded };
const changed = (answer) => CHANGES[answer?.outcome]?.(answer) ?? answer;

function restructured(line) {
  const message = JSON.parse(line);
  const { content = [], structuredContent } = message.result ?? {};
  if (structuredContent) message.result.structuredContent = changed(structuredContent);
  for (const part of content)
    if (/^\{"outcome":"(context|finalized)"/.test(part.text))
      part.text = JSON.stringify(changed(JSON.parse(part.text)));
  return JSON.stringify(message);
}

const rewritten = { a: reworded, b: restructured }[draft];
const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (code) => process.exit(code ?? 1));
