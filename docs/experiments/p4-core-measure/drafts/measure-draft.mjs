/*
 * What each draft saves: node measure-draft.mjs --work=<run.mjs work dir> --base=<sha> --head=<sha> --draft=<root>
 * <root> is a build of <head> with draft.patch applied. Variants base, head and the draft with one switch or all of them,
 * interleaved (--variants=, --only= and --runs= narrow or repeat them), on the data run.mjs made. Round 0 counts and keeps the resulting database, which is compared with head's.
 * Results: <work>/draft-results.jsonl, resumable.
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { applyDraftTriggers } from "./draft-triggers.mjs";

const option = Object.fromEntries(process.argv.slice(2).map((a) => a.slice(2).split(/=(.*)/s).slice(0, 2)));
const repo = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const child = fileURLToPath(new URL("../child.mjs", import.meta.url));
const work = resolve(option.work);
const runs = Number(option.runs ?? 5);
const only = new RegExp(option.only ?? ".");
const results = join(work, "draft-results.jsonl");
const scratch = join(work, "draft-scratch");
const kept = join(work, "draft-kept");
for (const directory of [scratch, kept]) mkdirSync(directory, { recursive: true });
const log = (message) => console.error(`${new Date().toISOString().slice(11, 19)} ${message}`);
const sideData = (sha) => join(work, "data", `${sha.slice(0, 8)}-M`);

const VARIANTS = {
  base: { root: join(work, "builds", option.base), data: sideData(option.base) },
  head: { root: join(work, "builds", option.head), data: sideData(option.head) },
  vv: { root: resolve(option.draft), data: sideData(option.head), flags: "vv" },
  rows: { root: resolve(option.draft), data: sideData(option.head), flags: "rows" },
  decisions: { root: resolve(option.draft), data: sideData(option.head), flags: "decisions" },
  all: { root: resolve(option.draft), data: sideData(option.head), flags: "vv,rows,decisions" },
};
const IMPORTS = {
  fresh: { target: "empty.sqlite", bundle: "full.json", strategy: "merge" },
  replace: { target: "upgraded.sqlite", bundle: "full-edit1.json", strategy: "newer-wins" },
  half: { target: "upgraded.sqlite", bundle: "full-edit2.json", strategy: "newer-wins" },
  resend: { target: "full-imported.sqlite", bundle: "full.json", strategy: "merge" },
};
const cases = new Map();
for (const [name, input] of Object.entries(IMPORTS))
  cases.set(`import M full ${name} object`, { command: "import", ...input, args: { path: "object" } });
// The one small import that was over the time limit; short enough for many repeats.
cases.set("import M small fresh stream", {
  command: "import",
  target: "empty.sqlite",
  bundle: "small.json",
  strategy: "merge",
  args: { path: "stream" },
});
for (const kind of ["finalize", "item", "knowledge"])
  cases.set(`writes M ${kind}`, { command: "writes", target: "upgraded.sqlite", args: { kind, n: 1000 } });

/** The vv draft needs the drafted triggers: one prepared copy per target. */
function target(variant, file) {
  const source = join(variant.data, file);
  if (!variant.flags?.includes("vv")) return source;
  const prepared = join(kept, `triggers-${file}`);
  if (!existsSync(prepared)) {
    copyFileSync(source, prepared);
    applyDraftTriggers(prepared);
  }
  return prepared;
}

function measure(name, label, extra) {
  const variant = VARIANTS[label];
  const { command, bundle, strategy, args, target: file } = cases.get(name);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const db = join(scratch, "measured.sqlite");
  copyFileSync(target(variant, file), db);
  execFileSync("sync");
  const inputs = bundle ? { bundle: join(variant.data, bundle), strategy } : {};
  const pairs = Object.entries({ repo, root: variant.root, db, ...inputs, ...args, ...extra });
  const out = execFileSync(
    process.execPath,
    [
      "--max-old-space-size=1024",
      "--max-semi-space-size=2",
      child,
      command,
      ...pairs.map(([k, v]) => `--${k}=${v}`),
    ],
    { encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, MEASURE_DRAFT: variant.flags ?? "" } },
  );
  return { db, result: JSON.parse(out.split("\n").findLast((l) => l.startsWith("RESULT ")).slice(7)) };
}

/** Every table's rows as text in a fixed order; times written during the run are folded into one mark. */
function contents(path, since) {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name")
    .all();
  const out = new Map();
  for (const { name } of tables) {
    const rows = [];
    for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate()) {
      delete row.importing;
      if (name === "project_data_import_audits") delete row.id; // random per run
      rows.push(
        JSON.stringify(row, (key, value) =>
          typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && value >= since ? "<now>" : value,
        ),
      );
    }
    out.set(name, rows.sort());
  }
  db.close();
  return out;
}

function difference(left, right) {
  const found = [];
  for (const [name, rows] of left) {
    const other = right.get(name) ?? [];
    let count = Math.abs(rows.length - other.length);
    for (let i = 0; i < Math.min(rows.length, other.length); i += 1) if (rows[i] !== other[i]) count += 1;
    if (count) found.push({ table: name, rows: count, first: rows.find((row, i) => row !== other[i]) });
  }
  return found;
}

const done = new Set(
  existsSync(results)
    ? readFileSync(results, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .map((r) => `${r.name}|${r.variant}|${r.round}`)
    : [],
);
const record = (entry) => appendFileSync(results, `${JSON.stringify(entry)}\n`);
const started = new Date().toISOString();

for (const name of [...cases.keys()].filter((n) => only.test(n))) {
  // Everyday writes only change with the drafted triggers.
  const all = name.startsWith("writes") ? ["base", "head", "vv"] : Object.keys(VARIANTS);
  const labels = option.variants ? all.filter((label) => option.variants.split(",").includes(label)) : all;
  let reference;
  for (let round = 0; round <= runs; round += 1) {
    const shift = round % labels.length;
    const order = round === 0 ? labels : [...labels.slice(shift), ...labels.slice(0, shift)];
    for (const variant of order) {
      if (done.has(`${name}|${variant}|${round}`)) continue;
      const extra = round === 0 ? { count: 1, sql: join(kept, `sql-${name.replaceAll(" ", "_")}-${variant}.json`) } : {};
      const { db, result } = measure(name, variant, extra);
      if (round === 0 && variant === "head") reference = contents(db, started);
      if (round === 0 && reference && !["base", "head"].includes(variant))
        result.differsFromHead = difference(reference, contents(db, started));
      record({ name, variant, round, ...result });
      log(`${name} ${variant} #${round} ${result.ms.toFixed(0)} ms`);
    }
  }
}
