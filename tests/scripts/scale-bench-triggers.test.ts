// The triggers, concurrency groups and L switch of the scale workflows, read from the workflow files and run as GitHub runs
// them (#659, CI ruling 2026-12-11, points 1 and 7): no paths filter, no push cancels another, every integration push runs
// L. scale-bench.yml (M and the routine WAL part) and equivalence.yml carry no job-level `if`, and so does ci.yml: a job
// that a condition skips reports a skipped check run, which GitHub counts as success even when its name is required, so
// it would cover a failed run of that name on the same commit. Every other workflow file may gate its jobs (scale-bench-l.yml
// does, by the switch), because none of its names is one of those: the required names are unique across the files.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { JOB_TIERS, jobCaseProblems, jobTierProblems } from "../../packages/storage/bench/lib/scale-gates.mjs";
import { spawnBounded } from "../helpers/bounded-process.js";

const readWorkflow = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)), "utf8");
// scale-bench.yml: the M tier. scale-bench-l.yml: the L tier, behind the switch. equivalence.yml: the equivalence run.
const workflow = readWorkflow("scale-bench.yml");
const workflowL = readWorkflow("scale-bench-l.yml");
const workflowEquivalence = readWorkflow("equivalence.yml");
const workflowCi = readWorkflow("ci.yml");
const lines = workflowL.split("\n");
const integrationRef = "refs/heads/claude/backend-redesign-1.8";
const directories: string[] = [];

interface Context {
  event_name: string;
  ref: string;
  run_id: number;
  message?: string;
  scale_l?: string;
  /** For a dispatch: the workflow file that is dispatched (a dispatch runs one file). */
  dispatched?: string;
}

function indentOf(line: string) {
  return line.length - line.trimStart().length;
}

function isContent(line: string) {
  return line.trim() !== "" && !line.trimStart().startsWith("#");
}

// The lines under the first line matching `header`, up to the next content line indented no deeper than the header.
function blockAfter(header: RegExp, source: string[] = lines) {
  const start = source.findIndex((line) => header.test(line));
  expect(start, `${header} in a scale workflow`).toBeGreaterThanOrEqual(0);
  const depth = indentOf(source[start]!);
  const end = source.findIndex((line, index) => index > start && isContent(line) && indentOf(line) <= depth);
  return { start, body: source.slice(start + 1, end === -1 ? undefined : end) };
}

// GitHub's expression syntax limited to what a group uses: context names, string literals, ==, && and ||.
function evaluate(expression: string, context: Context) {
  const values: Record<string, string | number> = {
    "github.event_name": context.event_name,
    "github.ref": context.ref,
    "github.run_id": context.run_id,
    "needs.switch.outputs.scale_l": context.scale_l ?? "",
  };
  const tokens = expression.match(/'[^']*'|==|&&|\|\||[\w.]+|\S/g) ?? [];
  const javascript = tokens.map((token) => {
    if (token in values) return JSON.stringify(values[token]);
    if (token === "(" || token === ")") return token;
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1));
    if (token === "==") return "===";
    if (token === "&&" || token === "||") return token;
    throw new Error(`unsupported token ${token} in ${expression}`);
  });
  return String(new Function(`return (${javascript.join(" ")});`)());
}

function concurrencyGroup(text: string, context: Context) {
  const group = blockAfter(/^concurrency:/, text.split("\n")).body.find((line) =>
    line.trimStart().startsWith("group:"),
  );
  expect(group, "concurrency.group").toBeDefined();
  return group!
    .trim()
    .slice("group:".length)
    .trim()
    .replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => evaluate(expression.trim(), context));
}

// The switch job's step, run with the env its workflow declares.
function lSwitch(context: Context) {
  const job = blockAfter(/^ {2}switch:/);
  const step = job.body;
  const env: Record<string, string> = {};
  const envStart = step.findIndex((line) => line.trim() === "env:");
  if (envStart !== -1) {
    const envDepth = indentOf(step[envStart]!);
    for (const line of step.slice(envStart + 1)) {
      if (isContent(line) && indentOf(line) <= envDepth) break;
      const entry = /^\s*(\w+):\s*\$\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(line);
      if (!entry) continue;
      const source: Record<string, string | undefined> = {
        "github.ref": context.ref,
        "github.event_name": context.event_name,
        "github.event.head_commit.message": context.message,
      };
      env[entry[1]!] = source[entry[2]!] ?? "";
    }
  }
  const runIndex = step.findIndex((line) => line.trim() === "run: |");
  expect(runIndex, "the switch step's run script").toBeGreaterThanOrEqual(0);
  const runDepth = indentOf(step[runIndex]!);
  const script: string[] = [];
  for (const line of step.slice(runIndex + 1)) {
    if (isContent(line) && indentOf(line) <= runDepth) break;
    script.push(line.slice(runDepth + 2));
  }
  const directory = mkdtempSync(join(tmpdir(), "wi-scale-switch-"));
  directories.push(directory);
  const output = join(directory, "output");
  writeFileSync(output, "");
  const result = spawnBounded("bash", ["-e", "-c", script.join("\n")], {
    env: { ...process.env, ...env, GITHUB_OUTPUT: output },
  });
  expect(result.status, result.stderr).toBe(0);
  return readFileSync(output, "utf8").trim();
}

// The condition of a job as GitHub reads it: a one-line `if:` or a folded `if: >-` block.
function jobCondition(job: string) {
  const { body } = blockAfter(new RegExp(`^ {2}${job}:`));
  const at = body.findIndex((line) => /^\s{4}if:/.test(line));
  expect(at, `${job}'s if`).toBeGreaterThanOrEqual(0);
  const first = body[at]!.replace(/^\s{4}if:\s*/, "");
  if (first !== ">-") return first;
  const folded: string[] = [];
  for (const line of body.slice(at + 1)) {
    if (indentOf(line) <= 4) break;
    folded.push(line.trim());
  }
  return folded.join(" ");
}

// The events a workflow file listens to: the keys under its `on:`.
function eventsOf(text: string) {
  const source = text.split("\n");
  const start = source.findIndex((line) => /^on:/.test(line));
  expect(start, "on: in a workflow").toBeGreaterThanOrEqual(0);
  const events: string[] = [];
  for (const line of source.slice(start + 1)) {
    if (isContent(line) && indentOf(line) === 0) break;
    const event = /^ {2}(\w+):/.exec(line);
    if (event) events.push(event[1]!);
  }
  return events;
}

// The tiers an event runs: M when the file of the M tier listens to the event (its job has no condition), L when the file of
// the L tier does and the condition of its job holds. A dispatch runs the one file that is dispatched.
function tiersRun(context: Context) {
  const scaleL = lSwitch(context).replace("scale_l=", "");
  const full = { ...context, scale_l: scaleL };
  const dispatched = (file: string) => context.dispatched === undefined || context.dispatched === file;
  const runsM = eventsOf(workflow).includes(context.event_name) && dispatched("scale-bench.yml");
  const runsL =
    eventsOf(workflowL).includes(context.event_name) &&
    dispatched("scale-bench-l.yml") &&
    evaluate(jobCondition("scale-l"), full) === "true";
  return [...(runsM ? ["M"] : []), ...(runsL ? ["L"] : [])];
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the scale workflows", () => {
  it("have no paths filter on any trigger, and run on a push; only the M file runs on a pull request", () => {
    for (const [file, text] of [
      ["scale-bench.yml", workflow],
      ["scale-bench-l.yml", workflowL],
      ["equivalence.yml", workflowEquivalence],
    ] as const) {
      const on = text.split("\n").slice(text.split("\n").findIndex((line) => /^on:/.test(line)));
      const block = on.slice(
        0,
        on.findIndex((line, index) => index > 0 && isContent(line) && indentOf(line) === 0),
      );
      expect(
        block.filter((line) => /\bpaths(-ignore)?\s*:/.test(line)),
        file,
      ).toEqual([]);
      expect(eventsOf(text), file).toContain("push");
      expect(eventsOf(text), file).toContain("workflow_dispatch");
    }
    expect(eventsOf(workflow)).toContain("pull_request");
    expect(eventsOf(workflowL)).not.toContain("pull_request");
    expect(eventsOf(workflowL)).toContain("schedule");
    expect(eventsOf(workflowEquivalence)).not.toContain("pull_request");
  });

  it("put every push in its own concurrency group; a pull request's newer run replaces its older one", () => {
    const group = (text: string, context: Context) => concurrencyGroup(text, context);
    const push = { event_name: "push", ref: integrationRef };
    for (const text of [workflow, workflowL, workflowEquivalence]) {
      expect(group(text, { ...push, run_id: 101 })).not.toBe(group(text, { ...push, run_id: 102 }));
      expect(group(text, { ...push, run_id: 101 })).toContain("101");
      const card = { event_name: "push", ref: `${integrationRef}-scale` };
      expect(group(text, { ...card, run_id: 101 })).not.toBe(group(text, { ...card, run_id: 102 }));
    }
    const pullRequest = { event_name: "pull_request", ref: "refs/pull/7/merge" };
    expect(group(workflow, { ...pullRequest, run_id: 101 })).toBe(group(workflow, { ...pullRequest, run_id: 102 }));
    expect(group(workflow, { ...pullRequest, run_id: 101 })).not.toBe(
      group(workflow, { ...pullRequest, ref: "refs/pull/8/merge", run_id: 101 }),
    );
  });

  it.each([
    ["every push to the integration branch", integrationRef, "Merge card X", "true"],
    ["[scale-l] in a stream branch's head title", `${integrationRef}-scale`, "Card X [scale-l]\n\nbody", "true"],
    ["a stream branch without it in the title", `${integrationRef}-scale`, "Card X", "false"],
    ["[scale-l] only below the title", `${integrationRef}-scale`, "Card X\n\nmentions [scale-l]", "false"],
    ["a branch whose name only starts with the integration ref", `${integrationRef}-x`, "Card X", "false"],
  ])("the L switch: %s", (_, ref, message, expected) => {
    expect(lSwitch({ event_name: "push", ref, run_id: 1, message })).toBe(`scale_l=${expected}`);
  });

  it("gate every L part on the switch", () => {
    const gated = lines.filter((line) => line.includes("needs.switch.outputs.scale_l == 'true'"));
    expect(gated).toHaveLength(3);
  });

  // What each event owes (docs/testing.md, "規模基準"): the items of the tiers it runs, so an event that should have run
  // a tier and did not is a wrong version of these files. A pull request owes M, an integration push M and L.
  it.each([
    ["a pull request", { event_name: "pull_request", ref: "refs/pull/7/merge" }, ["M"]],
    ["a push to the integration branch", { event_name: "push", ref: integrationRef }, ["M", "L"]],
    ["a push to a stream branch", { event_name: "push", ref: `${integrationRef}-scale`, message: "Card X" }, ["M"]],
    [
      "a push to a stream branch with [scale-l]",
      { event_name: "push", ref: `${integrationRef}-scale`, message: "Card X [scale-l]" },
      ["M", "L"],
    ],
    ["the nightly run", { event_name: "schedule", ref: "refs/heads/main" }, ["L"]],
    [
      "a dispatch of the M file",
      { event_name: "workflow_dispatch", ref: integrationRef, dispatched: "scale-bench.yml" },
      ["M"],
    ],
    [
      "a dispatch of the L file",
      { event_name: "workflow_dispatch", ref: integrationRef, dispatched: "scale-bench-l.yml" },
      ["L"],
    ],
  ])("run the tiers of their event: %s", (_, context, expected) => {
    expect(tiersRun({ ...context, run_id: 1 })).toEqual(expected);
  });
});

// The jobs of a workflow file: each id with its name and its job-level `if` (undefined when it has none).
function jobsOf(text: string) {
  const source = text.split("\n");
  const first = source.findIndex((line) => /^jobs:/.test(line));
  expect(first, "jobs: in a workflow").toBeGreaterThanOrEqual(0);
  const jobs: Array<{ id: string; name: string | undefined; condition: string | undefined; needs: boolean }> = [];
  let current: (typeof jobs)[number] | undefined;
  for (const [index, line] of source.entries()) {
    if (index <= first) continue;
    const id = /^ {2}([\w-]+):\s*$/.exec(line);
    if (id) {
      current = { id: id[1]!, name: undefined, condition: undefined, needs: false };
      jobs.push(current);
      continue;
    }
    const name = /^ {4}name:\s*(.+)$/.exec(line);
    if (current && name) current.name = name[1]!.trim();
    if (current && /^ {4}needs:/.test(line)) current.needs = true;
    const condition = /^ {4}if:\s*(.*)$/.exec(line);
    if (current && condition) {
      const folded = [condition[1]!.trim()];
      if (folded[0] === ">-") {
        folded.length = 0;
        for (const next of source.slice(index + 1)) {
          if (indentOf(next) <= 4) break;
          folded.push(next.trim());
        }
      }
      current.condition = folded.join(" ");
    }
  }
  return jobs;
}

// A required check name is never skipped: for every name n and every event e that creates a check run of n on a commit, n
// runs in e or is not created in e. A job skipped by its own `if` is created, skipped, and GitHub counts it as success;
// so does one that its `needs` failed. Two things make that impossible, both checked on the files (RT4-M2):
//   1. in a file with required names, a job has no condition that can skip it, and one with `needs` has `always()`;
//   2. no other file has a name of R, the required ones: names(F) and R are disjoint for every file F in the directory.
//      GitHub reads the latest check suite of each workflow and calls a name used by several "ambiguous".
describe("the required check names are never skipped", () => {
  const required = [
    ["ci.yml", workflowCi],
    ["scale-bench.yml", workflow],
    ["equivalence.yml", workflowEquivalence],
  ] as const;
  const directory = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/.test(file));
  const others = files.filter((file) => !required.some(([name]) => name === file));
  // `always()` runs the job whatever its needs did: a summary, never a skip.
  const skippable = (text: string) =>
    jobsOf(text).filter((job) => job.condition !== "always()" && (job.condition !== undefined || job.needs));
  // The name of a job is its `name:`, or its id. A `${{ ... }}` stands for any text, so two names collide when either,
  // read as a pattern, matches the other: "Quality (${{ a }})" collides with "Quality (${{ a }}, ${{ b }})".
  const namesOf = (text: string) => jobsOf(text).map((job) => job.name ?? job.id);
  const pattern = (name: string) =>
    new RegExp(
      `^${name
        .split(/\$\{\{.*?\}\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    );
  const collide = (left: string, right: string) => pattern(left).test(right) || pattern(right).test(left);
  const collisions = (text: string) => {
    const taken = required.flatMap(([, source]) => namesOf(source));
    return namesOf(text).filter((name) => taken.some((other) => collide(name, other)));
  };

  it("reads every workflow file, and the three files with required names are among them", () => {
    expect(files).toEqual(expect.arrayContaining(required.map(([name]) => name)));
    expect(others).toEqual(expect.arrayContaining(["release.yml", "scale-bench-l.yml"]));
  });

  it.each(required)("no job of %s has a condition that can skip it, or a needs without always()", (_, text) => {
    expect(jobsOf(text).length).toBeGreaterThan(0);
    expect(skippable(text)).toEqual([]);
  });

  it.each(others)("%s has no job named like a required check", (file) => {
    const text = readFileSync(join(directory, file), "utf8");
    expect(jobsOf(text).length).toBeGreaterThan(0);
    expect(collisions(text), file).toEqual([]);
  });

  it("is red for a job of the M file that a condition gates, and for one with needs and no always()", () => {
    const gated = workflow.replace("  scale-m:\n", "  scale-m:\n    if: github.event_name == 'push'\n");
    expect(gated).not.toBe(workflow);
    expect(skippable(gated)).toHaveLength(1);
    const dependent = workflow.replace("  scale-m:\n", "  scale-m:\n    needs: wal-limit\n");
    expect(dependent).not.toBe(workflow);
    expect(skippable(dependent)).toHaveLength(1);
  });

  it("is red for a name of another file that equals, or contains as a pattern, a required one", () => {
    const release = readFileSync(join(directory, "release.yml"), "utf8");
    expect(collisions(release)).toEqual([]);
    expect(collisions(release.replace("name: Release quality (", "name: Quality ("))).toEqual([
      "Quality (${{ matrix.os }})",
    ]);
    expect(collisions(release.replace("name: Release E2E (", "name: E2E ("))).toEqual(["E2E (${{ matrix.browser }})"]);
    expect(
      collisions(release.replace("name: Release quality (${{ matrix.os }})", "name: Quality (windows-latest, a)")),
    ).toHaveLength(1);
  });
});

// The tiers a job measures are what its `--tier=` says; the table in lib/scale-gates.mjs is what it owes. The two are
// compared here from the file, so a job edited to measure less is red before it runs (a run of the wrong version also
// fails in the bench itself, by GITHUB_JOB). The arguments a job may carry are exactly {--tier, --report}: another one,
// `--case=search` above all, would change what is measured under the name of the job (RT3-M2).
describe("the scale jobs owe the tiers of their table", () => {
  const fileOfJob = (job: string) => (job === "scale-m" ? workflow : workflowL);
  const commandOf = (text: string, job: string) => {
    const jobLines = text.split("\n");
    const start = jobLines.findIndex((line) => new RegExp(`^ {2}${job}:`).test(line));
    expect(start, `${job} in its workflow`).toBeGreaterThanOrEqual(0);
    const end = jobLines.findIndex((line, index) => index > start && /^ {2}[\w-]+:/.test(line));
    const found = jobLines
      .slice(start, end === -1 ? undefined : end)
      .flatMap((line) => /test:performance:scale -- (.*)$/.exec(line)?.[1] ?? []);
    expect(found, `${job}'s scale command`).toHaveLength(1);
    return found[0]!.split(/\s+/);
  };
  const tiersOfJob = (text: string, job: string) =>
    commandOf(text, job)
      .find((argument) => argument.startsWith("--tier="))!
      .slice("--tier=".length)
      .split(",");
  const argumentNames = (text: string, job: string) => new Set(commandOf(text, job).map((a) => a.split("=")[0]));

  it.each(Object.keys(JOB_TIERS))("the job %s measures at least its tiers", (job) => {
    expect(jobTierProblems(job, tiersOfJob(fileOfJob(job), job))).toEqual([]);
  });

  it.each(Object.keys(JOB_TIERS))("the job %s takes exactly --tier and --report", (job) => {
    expect(argumentNames(fileOfJob(job), job)).toEqual(new Set(["--tier", "--report"]));
  });

  it("is red for --case=search added to the M job: the set differs, and the bench refuses it by GITHUB_JOB", () => {
    const wrong = workflow.replace("--report=scale-report-m.json", "--report=scale-report-m.json --case=search");
    expect(wrong).not.toBe(workflow);
    expect(argumentNames(wrong, "scale-m")).not.toEqual(new Set(["--tier", "--report"]));
    expect(jobCaseProblems("scale-m", "search")).toEqual([expect.stringContaining("takes no --case=search")]);
    expect(jobCaseProblems("scale-m", undefined)).toEqual([]);
    expect(jobCaseProblems(undefined, "search")).toEqual([]);
  });

  it("is red for the M job changed to --tier=S", () => {
    const wrong = workflow.replace("--tier=S,M --report=scale-report-m.json", "--tier=S --report=scale-report-m.json");
    expect(wrong).not.toBe(workflow);
    expect(jobTierProblems("scale-m", tiersOfJob(wrong, "scale-m"))).toEqual([expect.stringContaining("missing M")]);
  });

  it("is red for the L job changed to --tier=S,M", () => {
    const wrong = workflowL.replace(
      "--tier=S,L --report=scale-report-l.json",
      "--tier=S,M --report=scale-report-l.json",
    );
    expect(wrong).not.toBe(workflowL);
    expect(jobTierProblems("scale-l", tiersOfJob(wrong, "scale-l"))).toEqual([expect.stringContaining("missing L")]);
  });
});
