// node --no-warnings docs/experiments/p40-request-rows/run-mutants.mjs
// Every wrong version below must turn a check red in the script it belongs to. Each is the built copy with one text
// replaced; the scripts run as they are. The first run, with nothing replaced, must be green.
/* global URL */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { mutatedProduct, patchedProduct } from "./setup.mjs";
import { Report } from "../exit-open-requests/report.mjs";
import { folder } from "./world.mjs";

const PAGES = "packages/storage/dist/knowledge-page-service.js";
const TRANSFER = "packages/storage/dist/project-data-transfer.js";
const ALL_WAITING = "pendingRequests(current).map(({ id }) => requestRef(id))";
const SAVE = "this.answerSeen(current, read ? read.requests : options.seenRequests, { versionId });";
const PAGE_HERE = "!availableIds.knowledge_pages.has(pageId))";

const MUTANTS = [
  {
    name: "A: the upgrade gives a request a random id",
    script: "run-migration",
    file: "packages/storage/dist/schema-migrations.js",
    from: "SELECT 'page:' || id || ':' || update_requested_at AS id,",
    to: "SELECT lower(hex(randomblob(16))) AS id,",
  },
  {
    name: "A: a file's cell gets another id than the upgrade gives",
    script: "run-migration",
    file: TRANSFER,
    from: "id: `page:${String(page.id)}:${requestedAt}`,",
    to: "id: `file:${String(page.id)}:${requestedAt}`,",
  },
  {
    name: "A: the streaming import does not keep the old cell for the plan",
    script: "run-migration",
    file: TRANSFER,
    from: ", ...(PROJECT_DATA_LEGACY_COLUMNS[table] ?? [])]",
    to: "]",
  },
  {
    name: "A: an earlier migration reads the pages before the rows are there",
    script: "run-migration",
    file: "packages/storage/dist/stored-time-hashes.js",
    from: "return withUpdateRequestRows(db, () => {",
    to: "return ((_, read) => read())(db, () => {",
  },
  {
    name: "A: the file's spelling is put back into the cell that is gone",
    script: "run-migration",
    file: TRANSFER,
    from: "const [request] = retired ?",
    to: "const [request] = false ?",
  },
  {
    name: "B: a save settles whatever waits",
    script: "run-flows",
    file: PAGES,
    from: SAVE,
    to: `this.answerSeen(current, ${ALL_WAITING}, { versionId });`,
  },
  {
    name: "B: still correct settles nothing",
    script: "run-flows",
    file: PAGES,
    from: 'this.answerSeen(row, read.requests, "checked");',
    to: ";",
  },
  {
    name: "C: the file's state wins over an answer here",
    script: "run-exchange",
    file: TRANSFER,
    from: "row.answered_by = answers[0] ?? null;",
    to: "row.answered_by = theirs;",
  },
  {
    name: "C: each machine keeps its own of two answers",
    script: "run-exchange",
    file: TRANSFER,
    from: "row.answered_by = answers[0] ?? null;",
    to: "row.answered_by = current.answered_by ?? theirs;",
  },
  {
    name: "C: an answer waits for the page's body",
    script: "run-exchange",
    file: TRANSFER,
    from: PAGE_HERE,
    to: `${PAGE_HERE.slice(0, -1)} || (row.answered_by && conflictIds.knowledge_pages.has(pageId)))`,
  },
  {
    name: "D: the list searches the rows without the index",
    script: "run-volume",
    file: PAGES,
    from: "WHERE page_id = ${page}.id AND answered_by IS NULL ORDER BY",
    to: "WHERE +page_id = ${page}.id AND answered_by IS NULL ORDER BY",
  },
  {
    name: "E: a token that names no request settles all",
    script: "run-compat",
    file: PAGES,
    from: SAVE,
    to: `this.answerSeen(current, read ? (read.requests ?? ${ALL_WAITING}) : options.seenRequests, { versionId });`,
  },
];

function run(script, root) {
  const path = fileURLToPath(new URL(`./${script}.mjs`, import.meta.url));
  const child = spawn(process.execPath, ["--no-warnings", path, "--count", "2"], {
    env: { ...process.env, P40_PRODUCT: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (text += part));
  return new Promise((done) =>
    child.on("close", (code) =>
      done({
        code,
        red: text.split("\n").flatMap((line) => (line.startsWith("RED") ? [line.slice(3).trim()] : [])),
        text,
      }),
    ),
  );
}

const report = new Report("run-mutants");
const root = await patchedProduct();
const jobs = [{ name: "nothing replaced", script: "run-exchange" }, ...MUTANTS].map((mutant) => async () => {
  if (!mutant.file) {
    const { code, text } = await run(mutant.script, root);
    report.check(`${mutant.script} at this size, ${mutant.name}: green`, code === 0, text.slice(0, 600));
    return;
  }
  const home = folder("mutant");
  const { code, red, text } = await run(mutant.script, mutatedProduct(root, home, mutant));
  rmSync(join(home, "product"), { recursive: true, force: true });
  // Exit code 1 is a red check; 2 is a script that broke, which shows nothing.
  report.check(`${mutant.name} → ${mutant.script} is red`, code === 1 && red.length > 0, text.slice(0, 600));
  for (const name of red.slice(0, 3)) console.log(`            red: ${name}`);
  if (red.length > 3) console.log(`            and ${red.length - 3} more`);
});
const next = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job();
};
await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, next));
report.finish();
