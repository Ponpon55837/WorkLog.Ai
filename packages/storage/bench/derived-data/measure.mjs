import { spawnSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { isMainModule } from "../../../../scripts/main-module.mjs";
import { prepareBase } from "../equivalence/prepare-base.mjs";
import { FIXTURE_ROOT } from "../lib/upgrade-fixture.mjs";

/*
 * What the derived data costs, this build beside another one, from the same old file of synthetic facts:
 *
 *   node packages/storage/bench/derived-data/measure.mjs --old=<root of a built checkout> [--new=<root>] [--tier=S,M,L]
 *     [--rounds=40] [--workspace=<directory>] [--report=<file>]
 *
 * The file is written once per tier by the equivalence base (schema 46); each build upgrades a copy of it, builds its
 * projections as the sweep does, takes up single writes and rewrites every Session, each in its own process (size.mjs).
 * Then one process asks both builds' files the same questions in turn (readers.mjs). Nothing else may run meanwhile.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const { values: options } = parseArgs({
  options: {
    old: { type: "string" },
    new: { type: "string", default: join(here, "../../../..") },
    tier: { type: "string", default: "S" },
    rounds: { type: "string", default: "40" },
    workspace: { type: "string", default: join(FIXTURE_ROOT, "..", "wi-derived-data") },
    report: { type: "string" },
  },
});

function runChild(/** @type {string} */ script, /** @type {string[]} */ ...args) {
  const child = spawnSync(process.execPath, ["--expose-gc", join(here, script), ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (child.status !== 0) throw new Error(`${script} ${args.join(" ")} ended with ${child.status ?? child.signal}`);
  return child.stdout.trim() === "" ? undefined : JSON.parse(child.stdout);
}

function measureTier(
  /** @type {string} */ tier,
  /** @type {Record<"new" | "old", string>} */ roots,
  /** @type {string} */ workspace,
) {
  const facts = join(workspace, `facts-${tier}.sqlite`);
  runChild("facts.mjs", prepareBase({ log: console.error }), tier, facts);
  const files = { new: join(workspace, `new-${tier}`), old: join(workspace, `old-${tier}`) };
  const sizes = Object.fromEntries(
    /** @type {const} */ (["old", "new"]).map((side) => {
      rmSync(files[side], { recursive: true, force: true });
      mkdirSync(files[side], { recursive: true });
      copyFileSync(facts, join(files[side], "w.sqlite"));
      console.error(`${tier}: ${side} build`);
      return [side, runChild("size.mjs", roots[side], files[side])];
    }),
  );
  console.error(`${tier}: readers`);
  const readers = runChild("readers.mjs", roots.new, files.new, roots.old, files.old, options.rounds);
  return { ...sizes, readers };
}

function main() {
  if (!options.old) throw new Error("--old=<root of a built checkout to compare with> is required.");
  const roots = { new: resolve(options.new), old: resolve(options.old) };
  const workspace = resolve(options.workspace);
  mkdirSync(workspace, { recursive: true });
  let report;
  try {
    report = Object.fromEntries(options.tier.split(",").map((tier) => [tier, measureTier(tier, roots, workspace)]));
  } finally {
    // The project roots facts.mjs made: the upgrade bench refuses to start while they are there.
    rmSync(FIXTURE_ROOT, { recursive: true, force: true });
  }
  const text = JSON.stringify(report, null, 2);
  if (options.report) writeFileSync(options.report, `${text}\n`);
  else console.log(text);
}

if (isMainModule(import.meta)) main();
