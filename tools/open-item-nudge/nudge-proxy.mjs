// The real MCP server with one wording in its answers and resources: `nudge-proxy.mjs <jia|yi|bing> <server.js>`.
// jia passes everything on as it is, yi rewords, bing rewords and adds to each open item the days it has been open.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { PRESENT, REWORDED } from "./wordings.mjs";

const [variant, server] = process.argv.slice(2);
const DAY_MS = 86_400_000;

const reworded = (line) =>
  Object.keys(PRESENT).reduce((text, key) => text.replaceAll(PRESENT[key], REWORDED[key]), line);

function daysOpen(id) {
  const db = new DatabaseSync(process.env.WORK_INTELLIGENCE_DB, { readOnly: true });
  try {
    const row = db.prepare("SELECT created_at FROM outstanding_items WHERE id = ?").get(id);
    return row && { openDays: Math.floor((Date.now() - Date.parse(row.created_at)) / DAY_MS) };
  } finally {
    db.close();
  }
}

/** The lists of open items of a context and of a finalize receipt. */
const listsOf = (answer) => [
  answer?.relevant?.outstandingItems,
  answer?.relevant?.continuedOutstandingItems,
  answer?.related,
  answer?.continued,
];

function dated(answer) {
  for (const list of listsOf(answer))
    if (list?.items) list.items = list.items.map((i) => ({ ...i, ...daysOpen(i.id) }));
  return answer;
}

function withDays(line) {
  const message = JSON.parse(line);
  const { content = [], structuredContent } = message.result ?? {};
  if (structuredContent) dated(structuredContent);
  for (const part of content)
    if (/^\{"outcome":"(context|finalized)"/.test(part.text ?? ""))
      part.text = JSON.stringify(dated(JSON.parse(part.text)));
  return JSON.stringify(message);
}

const rewritten = { jia: (line) => line, yi: reworded, bing: (line) => withDays(reworded(line)) }[variant];
const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${rewritten(line)}\n`));
child.on("exit", (code) => process.exit(code ?? 1));
