import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { PROTOTYPES } from "./prototype-patches.mjs";
import { compareDatabases } from "./same-database.mjs";
import { buildVmProbe } from "./stage-probe.mjs";

/*
 * node docs/experiments/exit-upgrade-time/run-prototypes.mjs --fixture=<schema 46 file> [--only=<name>|all] [--runs=1]
 *   [--no-mistakes] [--out=<json>]
 *
 * Upgrades the file with the product and with a copy of the built product that has one prototype (prototype-patches.mjs),
 * then with all of them. The two upgraded files must hold the same (same-database.mjs); two upgrades by the unchanged
 * product come first, to show that what is compared does not vary by itself. What the preflight finds and what the space
 * check decides leave no trace in the file, so those two are compared by their answers. Each wrong version must be
 * told apart. Prints VM steps and time saved.
 */
const here = fileURLToPath(new URL(".", import.meta.url));
const storage = resolve(here, "..", "..", "..", "packages", "storage");
const option = (name, fallback) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const workspace = mkdtempSync(join(tmpdir(), "wi-upgrade-prototypes-"));
const probe = buildVmProbe();
const runs = Number(option("runs", "1"));
const only = option("only");

function patchedStorage(label, patches) {
  // The built product reads `../../../scripts` and its packages from where it stands.
  const directory = join(workspace, label, "packages", "storage");
  mkdirSync(directory, { recursive: true });
  symlinkSync(resolve(storage, "..", "..", "scripts"), join(workspace, label, "scripts"), "junction");
  cpSync(join(storage, "dist"), join(directory, "dist"), { recursive: true });
  copyFileSync(join(storage, "package.json"), join(directory, "package.json"));
  symlinkSync(join(storage, "node_modules"), join(directory, "node_modules"), "junction");
  for (const [file, apply] of patches) {
    const path = join(directory, "dist", file);
    writeFileSync(path, apply(readFileSync(path, "utf8")));
  }
  return join(directory, "dist");
}

async function upgrade(label, dist, mode = "staged") {
  const directory = mkdtempSync(join(workspace, `${label}-run-`));
  const db = join(directory, "upgrade.sqlite");
  copyFileSync(option("fixture"), db);
  if (mode === "plain") spawnSync("sh", ["-c", "sync; echo 3 > /proc/sys/vm/drop_caches"], { stdio: "ignore" });
  const out = join(directory, "result.json");
  const child = spawn(
    process.execPath,
    [join(here, "upgrade-child.mjs"), `--db=${db}`, `--storage=${dist}`, `--out=${out}`, `--mode=${mode}`, ...(probe ? [`--probe=${probe}`] : [])],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  const [status] = await once(child, "exit");
  if (status !== 0) throw new Error(`The upgrade with ${label} failed.`);
  rmSync(`${db}-backups`, { recursive: true, force: true });
  return { db, directory, ...JSON.parse(readFileSync(out, "utf8")) };
}

/** What the preflight reports on a small file with a time that is not one in the first and the last column of a table. */
async function findingsOf(dist) {
  const { StoredTimePreflight } = await import(pathToFileURL(join(dist, "stored-times.js")).href);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE a (x TEXT, y TEXT, z TEXT); CREATE TABLE b (x TEXT); CREATE TABLE c (x TEXT, y TEXT);
    INSERT INTO a VALUES ('2026-01-01T00:00:00.000Z', NULL, 'soon'), ('2026-01-01T00:00:00Z', NULL, 'soon'), ('2026-01-01T00:00:00Z', 7, NULL);
    INSERT INTO b VALUES ('2026-01-01T00:00:00+00:00'); INSERT INTO c VALUES ('never', '2026-01-01T00:00:00.000Z')`);
  const columns = ["a.x", "a.y", "a.z", "b.x", "c.x", "c.y"].map((name) => ({ table: name[0], column: name[2] }));
  const found = StoredTimePreflight.read(db, columns, []).findings();
  db.close();
  return JSON.stringify(found, (_, value) => (typeof value === "bigint" ? String(value) : value));
}

/** What the space check decides for a small file on disks with from nothing to eight times the file's size free. */
async function spaceDecisionsOf(dist) {
  const { planUpgradeSpace } = await import(pathToFileURL(join(dist, "upgrade-space.js")).href);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, x TEXT); CREATE INDEX i ON t(x);
    WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < 2000) INSERT INTO t SELECT k, printf('%0400d', k) FROM n`);
  const { bytes } = db.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size").get();
  const decisions = [];
  for (let eighths = 0; eighths <= 64; eighths += 1)
    for (const volumes of [1, 2, 3]) {
      const disk = {
        temporaryDirectory: () => "/t",
        volume: (directory) => (volumes === 1 ? "one" : directory.startsWith("/t") ? (volumes === 3 ? "three" : "one") : directory.startsWith("/b") ? "two" : "one"),
        free: () => Math.floor((bytes * eighths) / 8),
      };
      const plan = planUpgradeSpace(db, "/d/file.sqlite", "/b", disk);
      // A cap of three times the file is no cap: the largest growth measured is 1.1 times.
      const cap = plan.maxPageCount === undefined ? null : Math.min(plan.maxPageCount, 3 * (bytes / 4096));
      decisions.push(plan.fits ? { fits: true, backupBytes: plan.backupBytes, cap } : { fits: false, shortfall: plan.shortfall });
    }
  db.close();
  return JSON.stringify(decisions);
}

const stepsOf = (run) => run.staged.segments.reduce((sum, segment) => sum + (segment.name === "backup: VACUUM INTO" ? segment.ticks : segment.vmSteps), 0);
const sumOf = (run, counter) => run.staged.segments.reduce((sum, segment) => sum + segment[counter], 0);
const middle = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
async function inThrees(items, work) {
  const done = [];
  for (let index = 0; index < items.length; index += 3)
    done.push(...(await Promise.all(items.slice(index, index + 3).map(work))));
  return done;
}
let failed = false;
const results = [];
try {
  const original = join(storage, "dist");
  const [baseline, second] = await Promise.all(["product", "product-again"].map((label) => upgrade(label, original)));
  const answers = { findings: await findingsOf(original), decisions: await spaceDecisionsOf(original) };
  const differencesFrom = async (dist, run) => {
    const { differences, tables, rows } = compareDatabases(baseline.db, run.db);
    if (run.cacheSizeAfter !== baseline.cacheSizeAfter)
      differences.push(`the connection keeps a cache of ${run.cacheSizeAfter}, not ${baseline.cacheSizeAfter}`);
    if ((await findingsOf(dist)) !== answers.findings) differences.push("the preflight finds something else");
    if ((await spaceDecisionsOf(dist)) !== answers.decisions) differences.push("the space check decides something else");
    return { differences, tables, rows };
  };
  const again = await differencesFrom(original, second);
  console.log(`product twice: ${again.tables} tables, ${again.rows} rows: ${again.differences.length === 0 ? "the same" : again.differences.join("; ")}`);
  failed ||= again.differences.length > 0;

  const names = Object.keys(PROTOTYPES).filter((name) => only === undefined || only === "all" || name === only);
  const cases = (only === "all" ? [] : names).map((name) => [name, Object.entries(PROTOTYPES[name].apply)]);
  if (names.length > 1) cases.push(["all", names.flatMap((name) => Object.entries(PROTOTYPES[name].apply))]);
  const check = async ([name, patches]) => {
    const dist = patchedStorage(name, patches);
    const run = await upgrade(name, dist);
    const { differences, rows } = await differencesFrom(dist, run);
    rmSync(run.directory, { recursive: true, force: true });
    return { name, dist, run, differences, rows };
  };
  // Steps do not depend on what else runs, so these go three at a time; the timed runs below go alone.
  for (const { name, dist, run, differences, rows } of await inThrees(cases, check)) {
    const plain = { product: [], patched: [] };
    for (let index = 0; index < runs; index += 1)
      for (const side of index % 2 === 0 ? ["product", "patched"] : ["patched", "product"]) {
        const timed = await upgrade(`${name}-${side}`, side === "product" ? original : dist, "plain");
        plain[side].push(Math.round(timed.totalMs));
        rmSync(timed.directory, { recursive: true, force: true });
      }
    const saved = {
      steps: stepsOf(baseline) - stepsOf(run),
      ofSteps: stepsOf(baseline),
      pagesWritten: [sumOf(baseline, "pagesWritten"), sumOf(run, "pagesWritten")],
      pagesRead: [sumOf(baseline, "pagesRead"), sumOf(run, "pagesRead")],
      productMs: plain.product,
      patchedMs: plain.patched,
    };
    results.push({ name, ...saved, rows, same: differences.length === 0 });
    console.log(
      `${name}: ${rows} rows ${differences.length === 0 ? "the same" : `DIFFER: ${differences.join("; ")}`}; ${saved.steps} of ${saved.ofSteps} steps saved (${((100 * saved.steps) / saved.ofSteps).toFixed(1)} %); pages written ${saved.pagesWritten.join(" -> ")}, read ${saved.pagesRead.join(" -> ")}; plain ${plain.product.join("/")} -> ${plain.patched.join("/")} ms (median ${middle(plain.product)} -> ${middle(plain.patched)})`,
    );
    failed ||= differences.length > 0;
  }
  if (!process.argv.includes("--no-mistakes"))
    for (const { name, differences } of await inThrees(
      names.map((entry) => [`${entry}-wrong`, Object.entries(PROTOTYPES[entry].wrong)]),
      check,
    )) {
      console.log(`${name}: ${differences.length > 0 ? `red: ${differences.slice(0, 2).join("; ")}` : "NOT CAUGHT"}`);
      failed ||= differences.length === 0;
    }
  if (option("out")) writeFileSync(option("out"), `${JSON.stringify(results, null, 2)}\n`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
