import console from "node:console";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { buildProjections, connectProduct, openStore } from "./product.mjs";
import { withTotal } from "./wordings.mjs";
import { seedWorld } from "./world.mjs";

/*
 * node service.mjs <world folder>: the tool behind every run's `work` command. The product answers from the synthetic
 * database; this adds the run's wording to a first page and logs what was read. A run never sees its wording's name.
 */

const LISTS = new Set(["work_list_sessions", "work_search_knowledge"]);
const OPERATIONS = new Set([...LISTS, "work_get_session", "work_get_knowledge_history"]);
/** Rows of a page: the questions' truths are set for 60, and a run may ask for fewer. */
const PAGE_ROWS = 60;

const [worldRoot] = process.argv.slice(2);
if (!worldRoot) throw new Error("Usage: node service.mjs <world folder>");

const databasePath = join(worldRoot, "world.sqlite");
const seeded = existsSync(databasePath);
const store = openStore(databasePath);
if (!seeded) seedWorld(store, worldRoot);
buildProjections(store);
const product = await connectProduct(store);
const totals = new Map();

/** The records the whole list holds, counted by reading it to its end. */
async function countAll(operation, args) {
  const scope = { ...args };
  delete scope.limit;
  const key = JSON.stringify([operation, scope]);
  if (!totals.has(key)) {
    let count = 0;
    let cursor;
    do {
      const page = JSON.parse(await product.read(operation, cursor ? { ...scope, cursor } : scope));
      count += page.items.length;
      cursor = page.completeness?.nextCursor;
    } while (cursor);
    totals.set(key, count);
  }
  return totals.get(key);
}

async function listPage(operation, args, wording) {
  const limit = Number.isInteger(args.limit) ? Math.min(args.limit, PAGE_ROWS) : (args.limit ?? PAGE_ROWS);
  const text = await product.read(operation, { ...args, limit });
  const page = JSON.parse(text);
  if (!Array.isArray(page.items)) return { text };
  const log = { ids: page.items.map((item) => item.id), hasNext: page.completeness?.nextCursor !== undefined };
  if (args.cursor !== undefined) return { text, log };
  return { text: JSON.stringify(withTotal(page, wording, await countAll(operation, args))), log };
}

async function answer(wording, operation, args) {
  if (!OPERATIONS.has(operation)) return { text: JSON.stringify({ error: `Unknown operation: ${operation}` }) };
  if (LISTS.has(operation)) return listPage(operation, args, wording);
  return { text: await product.read(operation, args) };
}

async function serve(request) {
  const { run, operation, argumentsText } = JSON.parse(request);
  const { wording } = JSON.parse(readFileSync(join(worldRoot, "plan.json"), "utf8")).runs.find(({ id }) => id === run);
  let args;
  try {
    args = JSON.parse(argumentsText || "{}");
  } catch {
    return JSON.stringify({ error: "The arguments are not valid JSON." });
  }
  const { text, log } = await answer(wording, operation, args);
  appendFileSync(
    join(worldRoot, "calls.jsonl"),
    `${JSON.stringify({ run, operation, args, characters: text.length, ...log })}\n`,
  );
  return text;
}

createServer({ allowHalfOpen: true }, (socket) => {
  let request = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => (request += chunk));
  socket.on("end", () =>
    serve(request).then(
      (text) => socket.end(text),
      (error) => {
        console.error(error);
        socket.end(JSON.stringify({ error: "internal_error" }));
      },
    ),
  );
}).listen(join(worldRoot, "service.sock"), () => console.log("ready"));
