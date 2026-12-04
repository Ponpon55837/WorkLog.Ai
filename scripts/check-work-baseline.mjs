#!/usr/bin/env node
// Fails when packages/storage/bench/work-baseline.json raises a value against a base commit without a reason: each raise
// needs a new `raised` entry { measure, from, to, issue, reason } matching the two values, which
// `read-paths.bench.mjs --work --update-baseline --reason --issue` writes. A hand edit cannot pass without one, and a
// case newly marked pending must name its issue. docs/testing.md, "讀取工作量".
// Usage: node scripts/check-work-baseline.mjs --base <git ref> | --base-file <path> [--head-file <path>]
import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../..");
const BASELINE = "packages/storage/bench/work-baseline.json";

/** The problems of `head` against `base`; an empty list passes. */
export async function checkWorkBaseline(base, head) {
  const { unexplainedRaises } = await import(
    pathToFileURL(resolve(repositoryRoot, "packages/storage/bench/lib/work-gates.mjs")).href
  );
  const problems = unexplainedRaises(base, head);
  for (const [name, entry] of Object.entries(head.cases ?? {})) {
    const was = base.cases?.[name];
    if (was && !was.pending && entry.pending && !/#\d+/.test(String(entry.pending)))
      problems.push(`${name}: newly pending without an issue (pending: "<why>, #n")`);
  }
  return problems;
}

function baseFromGit(ref) {
  try {
    return JSON.parse(execFileSync("git", ["show", `${ref}:${BASELINE}`], { cwd: repositoryRoot, encoding: "utf8" }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A base without the file has nothing to raise from; any other failure (an unknown ref) must not pass silently.
    if (/does not exist|exists on disk, but not in/.test(message)) return { cases: {} };
    throw new Error(`Could not read ${BASELINE} at ${ref}: ${message}`, { cause: error });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const baseRef = valueOf("--base");
  const baseFile = valueOf("--base-file");
  if (!baseRef === !baseFile) {
    console.error("Usage: check-work-baseline.mjs --base <git ref> | --base-file <path> [--head-file <path>]");
    process.exit(2);
  }
  const base = baseFile ? JSON.parse(readFileSync(baseFile, "utf8")) : baseFromGit(baseRef);
  const head = JSON.parse(readFileSync(valueOf("--head-file") ?? resolve(repositoryRoot, BASELINE), "utf8"));
  const problems = await checkWorkBaseline(base, head);
  for (const problem of problems) console.error(`FAIL ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`Work baseline raises all carry a reason (against ${baseRef ?? baseFile}).`);
}
