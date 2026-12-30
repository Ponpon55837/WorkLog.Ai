// redo.mjs <commit> [--into <folder>] [--tests | --all-tests]: the move of phase 5 on another base, in one command.
//
// It works in worktrees of its own (`<folder>/base` and `<folder>/moved`), commits only there and pushes nothing. It stops
// where a person has to decide, says what, and starts over when run again. Exit 0 says that every step was green; else the
// red ones are listed at the end.
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { failingTests, Stop } from "./test-run.mjs";

const kit = import.meta.dirname;
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { into: { type: "string" }, tests: { type: "boolean" }, "all-tests": { type: "boolean" } },
});
if (positionals.length !== 1) throw new Error("Use: redo.mjs <commit> [--into <folder>] [--tests | --all-tests]");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 2 ** 28 }).trim();
const repository = git(kit, "rev-parse", "--show-toplevel");
const base = git(repository, "rev-parse", `${positionals[0]}^{commit}`);
const into = resolve(values.into ?? join(repository, "..", `p5-${base.slice(0, 9)}`));
const logs = join(into, "logs");
const trees = { base: join(into, "base"), moved: join(into, "moved") };
const vitest = (config, ...args) => ["node_modules/.bin/vitest", "run", "--root", ".", "--config", config, ...args];
const commit = (message) => {
  git(trees.moved, "add", "-A");
  git(trees.moved, "-c", "user.name=p5", "-c", "user.email=p5@localhost", "commit", "-q", "--no-verify", "-m", message);
};

/** Runs one command into its own log, without the log of an earlier run; answers its exit code, null after a signal. */
const exitOf = (name, cwd, [command, ...args], log = `${name}.log`) =>
  new Promise((done) => {
    rmSync(join(logs, log), { force: true });
    const from = Date.now();
    const out = [];
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => out.push(chunk));
    child.on("error", (error) => out.push(Buffer.from(String(error))));
    child.on("close", (code) => {
      writeFileSync(join(logs, log), Buffer.concat(out));
      const line = `${code === 0 ? "ok  " : "RED "} ${name}  ${Math.round((Date.now() - from) / 1000)} s`;
      console.log(line);
      appendFileSync(join(logs, "summary.txt"), `${line}\n`);
      done(code);
    });
  });
/** The steps that were not green: with one of them the whole run is not. */
const red = [];
const run = async (...args) => {
  const green = (await exitOf(...args)) === 0;
  if (!green) red.push(args[0]);
  return green;
};
const must = async (...args) => {
  if ((await exitOf(...args)) !== 0) throw new Stop(`${args[0]}, see ${join(logs, args[3] ?? `${args[0]}.log`)}`);
};
const kitScript = (name, ...args) => [process.execPath, join(kit, name), ...args];

/** Two runs into one folder would remove each other's trees and read each other's reports. */
const lock = join(into, "running");
function takeLock() {
  mkdirSync(into, { recursive: true });
  const holder = existsSync(lock) ? Number(readFileSync(lock, "utf8")) : undefined;
  if (holder !== undefined) {
    let alive = true;
    try {
      process.kill(holder, 0);
    } catch (error) {
      alive = error.code !== "ESRCH";
    }
    if (alive) throw new Stop(`run ${holder} works in ${into}; wait for it, or give another --into`);
    console.log(`LOOK run ${holder} is gone and left its lock, removed: ${lock}`);
    rmSync(lock);
  }
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  process.on("exit", () => rmSync(lock, { force: true }));
}

const PAGES = ["cards.md", "first-wave.md", "waves.md"];

async function prepare() {
  for (const tree of Object.values(trees)) if (existsSync(tree)) git(repository, "worktree", "remove", "--force", tree);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "summary.txt"), `${base}\n`);
  // What an earlier run answered must not stand when this one stops halfway.
  for (const name of readdirSync(logs).filter((name) => /^tests[-.].*(json|txt|log)$/.test(name)))
    rmSync(join(logs, name));
  for (const name of PAGES) rmSync(join(into, name), { force: true });
  for (const tree of Object.values(trees)) git(repository, "worktree", "add", "-q", "--detach", tree, base);
  // The patches were made on an older base; its files are in the history, so git merges the three versions.
  if (!existsSync(join(trees.moved, "scripts/move-modules.mjs"))) git(trees.moved, "apply", join(kit, "tools.patch"));
  if (!existsSync(join(trees.moved, "packages/storage/bench/lib/built-storage.mjs")))
    await must("prepare the files that load by path", trees.moved, [
      "git",
      ...["apply", "--3way", "--index", join(kit, "prepare.patch")],
    ]);
  commit("prepare the move");
  for (const [name, tree] of Object.entries(trees)) {
    await must(`install ${name}`, tree, ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"]);
    await must(`build ${name}`, tree, ["pnpm", "build"]);
  }
}

async function move() {
  const table = join(kit, "table.tsv");
  if (
    !(await run(
      "every file has a folder",
      trees.moved,
      kitScript("new-files.mjs", trees.moved, table),
      "new-files.tsv",
    ))
  )
    throw new Stop(`choose a folder for each row of ${join(logs, "new-files.tsv")} and add it to ${table}`);
  const there = new Set(
    readdirSync(join(trees.moved, "packages/storage/src"), { recursive: true, encoding: "utf8" }).map((f) =>
      basename(f),
    ),
  );
  const rows = readFileSync(table, "utf8").trim().split("\n");
  const gone = rows.filter((row) => !there.has(row.split("\t")[0]));
  if (gone.length > 0) console.log(`LOOK rows whose file is gone, left out: ${gone.join(", ")}`);
  const used = join(logs, "table.tsv");
  writeFileSync(used, `${rows.filter((row) => !gone.includes(row)).join("\n")}\n`);

  const tool = [process.execPath, "scripts/move-modules.mjs"];
  await must("move", trees.moved, [...tool, "apply", "--table", used]);
  git(trees.moved, "add", "-A");
  await run("verify the move", trees.moved, [...tool, "verify", "--base", "HEAD"], "verify.log");
  await run("repair what the move leaves", trees.moved, kitScript("after-move.mjs", trees.moved), "after-move.log");
  const changed = git(trees.moved, "diff", "HEAD", "--name-only", "--diff-filter=d").split("\n");
  await must("format", trees.moved, ["node_modules/.bin/prettier", "--write", "--ignore-unknown", ...changed]);
  commit("move the files of storage into the folders of their domains");
  await must("build the moved tree", trees.moved, ["pnpm", "build"]);
}

async function check() {
  // Both sides are judged by the one table; the commit before the move is the last but one.
  const sides = ["--against", "HEAD~1", "--table", join(logs, "table.tsv")];
  const boundaries = [process.execPath, "scripts/storage-boundaries/check.mjs", "--report", ...sides];
  await Promise.all([
    run(
      "same code",
      trees.moved,
      kitScript("prove/same-code.mjs", `${trees.moved}@${base}`, `${trees.moved}@HEAD`),
      "same-code.txt",
    ),
    run("typecheck", trees.moved, ["pnpm", "typecheck"]),
    run("lint", trees.moved, ["pnpm", "lint"]),
    (async () => {
      await run("boundaries", trees.moved, boundaries, "boundaries.txt");
      await must("cards", trees.moved, kitScript("cards.mjs", trees.moved), "cards.md");
      await must(
        "first wave",
        trees.moved,
        kitScript("first-wave.mjs", trees.moved, join(logs, "cards.md")),
        "first-wave.md",
      );
      const pages = ["cards.md", "first-wave.md"].map((name) => join(logs, name));
      await must("waves", trees.moved, kitScript("waves.mjs", trees.moved, ...pages), "waves.md");
      await run("unused exports", trees.moved, ["pnpm", "check:unused-exports"]);
      await run("format check", trees.moved, ["pnpm", "format:check"]);
    })(),
  ]);
}

const SUITES = {
  storage: "packages/storage/vitest.config.ts",
  mcp: "apps/mcp/vitest.config.ts",
  server: "apps/server/vitest.config.ts",
  scripts: "tests/scripts/vitest.config.ts",
};
const present = (files) => files.filter((file) => existsSync(join(trees.base, file)));
const fileOf = (failure) => failure.split(" ")[0];
/** One run of a suite; answers its failing tests, or throws `Stop`. */
function failing(suite, tree, workers, files, again = "") {
  const name = `tests-${suite}-${tree}${again}`;
  const path = join(logs, `${name}.json`);
  const cwd = trees[tree];
  const [command, ...list] = vitest(SUITES[suite], "--filesOnly", ...files);
  list[0] = "list";
  const expected = execFileSync(command, list, { cwd, encoding: "utf8" })
    .split("\n")
    .filter((line) => line.startsWith("tests/"));
  const report = ["--reporter=json", `--outputFile.json=${path}`];
  return failingTests(name, path, expected, () =>
    exitOf(name, cwd, vitest(SUITES[suite], `--maxWorkers=${workers}`, ...report, ...files)),
  );
}

/** Green <=> the red tests of both trees are the same set: one more is caused by the move, one fewer is not explained. */
async function compareTests() {
  const listed = present(readFileSync(join(kit, "layout-tests.txt"), "utf8").trim().split("\n"));
  const lines = [];
  for (const suite of values["all-tests"] ? Object.keys(SUITES) : ["storage"]) {
    const files = values["all-tests"] ? [] : listed;
    const [now, before] = [new Set(), new Set()];
    // A whole suite is run by itself: two at once would make each other late.
    for (const [tree, found] of [
      ["moved", now],
      ["base", before],
    ])
      for (const failure of await failing(suite, tree, 4, files)) found.add(failure);
    const [more, fewer] = [now.difference(before), before.difference(now)];
    if (more.size > 0) red.push(`${suite}: ${more.size} tests that are red only after the move`);
    if (fewer.size > 0) red.push(`${suite}: ${fewer.size} tests that are red only before the move`);
    // Shown to whoever looks into them, not judged: green alone does not say why it was red beside the others.
    const alone = more.size > 0 ? await failing(suite, "moved", 1, [...new Set([...more].map(fileOf))], "-alone") : [];
    lines.push(
      `## ${suite}: red on both ${now.intersection(before).size}, only after ${more.size}, only before ${fewer.size}`,
      ...[...now.intersection(before)].map((failure) => `both    ${failure}`),
      ...[...more].map(
        (failure) => `LOOK after  ${failure}${alone.includes(failure) ? ", alone as well" : ", not alone"}`,
      ),
      ...[...fewer].map((failure) => `LOOK before ${failure}`),
    );
  }
  writeFileSync(join(logs, "tests.txt"), `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
}

const from = Date.now();
try {
  takeLock();
  await prepare();
  await move();
  await check();
  if (values.tests || values["all-tests"]) await compareTests();
  for (const name of PAGES) cpSync(join(logs, name), join(into, name));
  console.log(
    `done in ${Math.round((Date.now() - from) / 1000)} s: ${trees.moved} (not pushed), logs and cards in ${into}`,
  );
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  red.push(`stopped: ${error.message}`);
}
if (red.length > 0) {
  console.log(`RED, ${red.length}:\n${red.map((step) => `  ${step}`).join("\n")}`);
  process.exitCode = 1;
}
