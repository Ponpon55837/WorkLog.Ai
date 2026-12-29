/*
 * Compares two commits: node docs/experiments/p4-core-measure/run.mjs --base=<sha> --head=<sha>
 * Options: --work=<dir> --runs=5 --only=<regexp of case names> --old=<1.7 ref>. Results: <work>/results.jsonl, resumable.
 * Each round runs base, head and base again (the noise: base against itself) in a rotating order, each measurement in a
 * fresh process on a fresh copy of the same data.
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const child = fileURLToPath(new URL("child.mjs", import.meta.url));
const option = Object.fromEntries(process.argv.slice(2).map((a) => a.slice(2).split(/=(.*)/s).slice(0, 2)));
if (!option.base || !option.head) throw new Error("--base=<sha> and --head=<sha> are required");
const work = resolve(option.work ?? join(tmpdir(), "p4-core-measure"));
const runs = Number(option.runs ?? 5);
const only = new RegExp(option.only ?? ".");
const results = join(work, "results.jsonl");
// Must match what the desktop App gives its backend (packages/desktop-core/src/backend/node-dependencies.ts).
const NODE_FLAGS = ["--max-old-space-size=1024", "--max-semi-space-size=2"];
const ROWS = { small: 20_000, full: 200_000 };

mkdirSync(work, { recursive: true });
const log = (message) => console.error(`${new Date().toISOString().slice(11, 19)} ${message}`);
const sh = (file, args, cwd) =>
  execFileSync(file, args, { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });

/** A built checkout of one ref, made once. */
function build(ref) {
  const sha = sh("git", ["rev-parse", `${ref}^{commit}`], repo)
    .toString()
    .trim();
  const root = join(work, "builds", sha);
  if (!existsSync(join(root, ".built"))) {
    log(`build ${ref} (${sha.slice(0, 8)})`);
    if (!existsSync(root)) sh("git", ["worktree", "add", "--detach", root, sha], repo);
    sh("pnpm", ["install", "--frozen-lockfile"], root);
    rmSync(join(root, ".work-intelligence-build-in-progress"), { force: true });
    sh("pnpm", ["--workspace-concurrency=1", "--filter", "@work-intelligence/storage...", "build"], root);
    writeFileSync(join(root, ".built"), "");
  }
  return { sha, root };
}

function run(command, args, { flags = [] } = {}) {
  const pairs = Object.entries({ repo, ...args }).map(([k, v]) => `--${k}=${v}`);
  const out = execFileSync(process.execPath, [...NODE_FLAGS, ...flags, child, command, ...pairs], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 28,
  });
  return JSON.parse(
    out
      .split("\n")
      .findLast((line) => line.startsWith("RESULT "))
      .slice(7),
  );
}

const builds = { base: build(option.base), head: build(option.head) };
const old = build(option.old ?? "v1.7.36");

/** Makes `path` once (and its `.json` answer), so a rerun reuses the data. */
function once(path, make) {
  if (!existsSync(`${path}.done`)) {
    log(`data ${path.slice(work.length + 1)}`);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    writeFileSync(`${path}.done`, JSON.stringify(make() ?? {}));
  }
  return JSON.parse(readFileSync(`${path}.done`, "utf8"));
}

/** The 1.7 file of a tier; its project folders live next to it. */
function oldFile(tier) {
  const directory = join(work, "data", `old-${tier}`);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `scale-${tier}.sqlite`);
  once(path, () => run("fixture", { root: old.root, tier, directory }));
  return path;
}

/** One side's own data of a tier: its upgraded database, empty database, export files and edited copies. */
function data(side, tier, size) {
  const { root, sha } = builds[side];
  const directory = join(work, "data", `${sha.slice(0, 8)}-${tier}`);
  mkdirSync(directory, { recursive: true });
  const file = (name) => join(directory, name);
  const database = file("upgraded.sqlite");
  once(database, () => {
    copyFileSync(oldFile(tier), database);
    return run("prepare", { root, db: database });
  });
  if (!size) return { database };
  const bundle = file(`${size}.json`);
  const exported = once(bundle, () => run("export", { root, db: database, out: bundle, rows: ROWS[size] }));
  const projects = file(`${size}.projects`);
  writeFileSync(projects, JSON.stringify(exported.projectIds));
  const empty = file("empty.sqlite");
  once(empty, () => run("create", { root, db: empty }));
  const imported = file(`${size}-imported.sqlite`);
  once(imported, () => {
    copyFileSync(empty, imported);
    run("import", { root, db: imported, bundle, path: "stream", strategy: "merge" });
  });
  const edited = (every) => {
    const out = file(`${size}-edit${every}.json`);
    once(out, () => {
      const copy = file("edit.sqlite");
      copyFileSync(database, copy);
      const counts = run("edit", { root, db: copy, projects, every });
      run("export", { root, db: copy, out, rows: ROWS[size] });
      rmSync(copy);
      return counts;
    });
    return out;
  };
  return { database, bundle, exported, empty, imported, edited };
}

/** name -> what one measurement of it does, given a side. */
const cases = new Map();
const scenarios = {
  fresh: (d) => ({ target: d.empty, bundle: d.bundle, strategy: "merge" }),
  replace: (d) => ({ target: d.database, bundle: d.edited(1), strategy: "newer-wins" }),
  half: (d) => ({ target: d.database, bundle: d.edited(2), strategy: "newer-wins" }),
  resend: (d) => ({ target: d.imported, bundle: d.bundle, strategy: "merge" }),
};
for (const tier of ["M", "L"])
  for (const size of ["full", "small"])
    for (const [scenario, inputs] of Object.entries(scenarios))
      for (const path of ["object", "stream"])
        cases.set(`import ${tier} ${size} ${scenario} ${path}`, (side) => {
          const { target, bundle, strategy } = inputs(data(side, tier, size));
          return { command: "import", target, args: { bundle, path, strategy } };
        });
for (const tier of ["S", "M", "L"])
  cases.set(`upgrade ${tier}`, () => ({ command: "upgrade", target: oldFile(tier), args: {} }));
for (const kind of ["finalize", "item", "knowledge"])
  cases.set(`writes M ${kind}`, (side) => ({
    command: "writes",
    target: data(side, "M").database,
    args: { kind, n: 1000 },
  }));

function measure(name, side, extra = {}, flags = []) {
  const { command, target, args } = cases.get(name)(side);
  const directory = join(work, "scratch");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const db = join(directory, "measured.sqlite");
  copyFileSync(target, db);
  sh("sync", []);
  return run(command, { root: builds[side].root, db, ...args, ...extra }, { flags });
}

const done = new Set(
  existsSync(results)
    ? readFileSync(results, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const r = JSON.parse(line);
          return `${r.name}|${r.base}|${r.head}|${r.arm}|${r.round}`;
        })
    : [],
);
const record = (name, arm, round, result) =>
  appendFileSync(
    results,
    `${JSON.stringify({ name, base: builds.base.sha, head: builds.head.sha, arm, round, ...result })}\n`,
  );

const ARMS = [
  ["base", "base"],
  ["head", "head"],
  ["base2", "base"],
];
const selected = [...cases.keys()].filter((name) => only.test(name));
for (const name of selected) {
  for (let round = 0; round <= runs; round += 1) {
    // Round 0 is the instrumented one (counts); rounds 1..runs are the timed ones.
    const order = round === 0 ? ARMS.slice(0, 2) : [...ARMS.slice(round % 3), ...ARMS.slice(0, round % 3)];
    for (const [arm, side] of order) {
      if (done.has(`${name}|${builds.base.sha}|${builds.head.sha}|${arm}|${round}`)) continue;
      const extra = round === 0 ? { count: 1, sql: join(work, `sql-${name.replaceAll(" ", "_")}-${arm}.json`) } : {};
      const result = measure(name, side, extra);
      record(name, arm, round, result);
      log(`${name} ${arm} #${round} ${result.ms.toFixed(0)} ms ${(result.peakKiB / 1024).toFixed(0)} MiB`);
    }
  }
}
