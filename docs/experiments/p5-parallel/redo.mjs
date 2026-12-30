// redo.mjs <commit> [--into <folder>] [--tests | --all-tests]: the move of phase 5 on another base, in one command.
//
// It works in worktrees of its own (`<folder>/base` and `<folder>/moved`), commits only there and pushes nothing. It stops
// where a person has to decide, says what, and starts over when run again.
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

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
class Stop extends Error {}

/** Runs one command into its own log; answers whether it ended well. */
const run = (name, cwd, [command, ...args], log = `${name}.log`) =>
  new Promise((done) => {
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
      done(code === 0);
    });
  });
const must = async (...args) => {
  if (!(await run(...args))) throw new Stop(`see ${join(logs, args[3] ?? `${args[0]}.log`)}`);
};
const kitScript = (name, ...args) => [process.execPath, join(kit, name), ...args];

async function prepare() {
  for (const tree of Object.values(trees)) if (existsSync(tree)) git(repository, "worktree", "remove", "--force", tree);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "summary.txt"), `${base}\n`);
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
  await run(
    "verify the move (LOOK: names in prose are false alarms)",
    trees.moved,
    [...tool, "verify", "--base", "HEAD"],
    "verify.log",
  );
  await run(
    "repair what the move leaves (LOOK)",
    trees.moved,
    kitScript("after-move.mjs", trees.moved),
    "after-move.log",
  );
  const changed = git(trees.moved, "diff", "HEAD", "--name-only", "--diff-filter=d").split("\n");
  await must("format", trees.moved, ["node_modules/.bin/prettier", "--write", "--ignore-unknown", ...changed]);
  commit("move the files of storage into the folders of their domains");
  await must("build the moved tree", trees.moved, ["pnpm", "build"]);
}

async function check() {
  const boundaries = [process.execPath, "scripts/storage-boundaries/check.mjs", "--report"];
  await Promise.all([
    run("typecheck", trees.moved, ["pnpm", "typecheck"]),
    run("lint", trees.moved, ["pnpm", "lint"]),
    (async () => {
      await run("boundaries", trees.moved, boundaries, "boundaries.txt");
      await run("cards", trees.moved, kitScript("cards.mjs", trees.moved), "cards.md");
      await run(
        "first wave",
        trees.moved,
        kitScript("first-wave.mjs", trees.moved, join(logs, "cards.md")),
        "first-wave.md",
      );
      await run("unused exports", trees.moved, ["pnpm", "check:unused-exports"]);
      await run("format check", trees.moved, ["pnpm", "format:check"]);
    })(),
  ]);
}

/** The failing tests of one run, by file and title. */
const failures = (name) =>
  JSON.parse(readFileSync(join(logs, `${name}.json`), "utf8")).testResults.flatMap(
    ({ name: file, assertionResults, status }) => {
      const path = file.slice(file.lastIndexOf("/tests/") + 1);
      const failed = assertionResults
        .filter((test) => test.status === "failed")
        .map((test) => `${path} > ${test.fullName}`);
      return failed.length === 0 && status === "failed" ? [`${path} (does not load)`] : failed;
    },
  );

const SUITES = {
  storage: "packages/storage/vitest.config.ts",
  mcp: "apps/mcp/vitest.config.ts",
  server: "apps/server/vitest.config.ts",
  scripts: "tests/scripts/vitest.config.ts",
};
const present = (files) => files.filter((file) => existsSync(join(trees.base, file)));
const fileOf = (failure) => failure.split(" ")[0];
/** One run of a suite; answers its failing tests. */
async function failing(suite, tree, workers, files, again = "") {
  const name = `tests-${suite}-${tree}${again}`;
  const report = ["--reporter=json", `--outputFile.json=${join(logs, `${name}.json`)}`];
  await run(name, trees[tree], vitest(SUITES[suite], `--maxWorkers=${workers}`, ...report, ...files));
  return failures(name);
}

async function compareTests() {
  const both = [];
  const caused = [];
  const passes = [];
  const compare = async (suite, now, before) => {
    both.push(...now.filter((failure) => before.includes(failure)));
    const only = now.filter((failure) => !before.includes(failure));
    if (only.length === 0) return;
    // A test that waits can fail beside others: it counts when it is red alone as well.
    const alone = await failing(suite, "moved", 1, [...new Set(only.map(fileOf))], "-alone");
    for (const failure of only) (alone.includes(failure) ? caused : passes).push(failure);
  };
  if (values["all-tests"])
    for (const suite of Object.keys(SUITES)) {
      const now = await failing(suite, "moved", 4, []);
      const files = present([...new Set(now.map(fileOf))]);
      await compare(suite, now, files.length > 0 ? await failing(suite, "base", 4, files) : []);
    }
  else {
    const listed = present(readFileSync(join(kit, "layout-tests.txt"), "utf8").trim().split("\n"));
    const [now, before] = await Promise.all(["moved", "base"].map((tree) => failing("storage", tree, 2, listed)));
    await compare("storage", now, before);
  }
  const answer = [
    `## red only after the move: ${caused.length}`,
    ...caused.map((failure) => `LOOK ${failure}`),
    `## red once after the move, green when run alone: ${passes.length}`,
    ...passes,
    `## red on both: ${both.length}`,
    ...both,
  ].join("\n");
  writeFileSync(join(logs, "tests.txt"), `${answer}\n`);
  console.log(answer);
}

const from = Date.now();
try {
  await prepare();
  await move();
  await check();
  if (values.tests || values["all-tests"]) await compareTests();
  for (const name of ["cards.md", "first-wave.md"]) cpSync(join(logs, name), join(into, name));
  console.log(
    `done in ${Math.round((Date.now() - from) / 1000)} s: ${trees.moved} (not pushed), logs and cards in ${into}`,
  );
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.log(`STOP ${error.message}`);
  process.exitCode = 1;
}
