// The triggers, concurrency groups and L switch of the scale workflows, read from the workflow files and run as GitHub runs
// them (#659, CI ruling 2026-12-11, points 1 and 7): no paths filter, no push cancels another, every integration push runs
// L. scale-bench.yml (M and the routine WAL part) and equivalence.yml carry no job-level `if`, and so does ci.yml: a job
// that a condition skips reports a skipped check run, which GitHub counts as success even when its name is required, so
// it would cover a failed run of that name on the same commit. Every other workflow file may gate its jobs (scale-bench-l.yml
// does, by the switch), because none of its names is one of those: the required names are unique across the files.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { JOB_TIERS, jobCaseProblems, jobTierProblems } from "../../packages/storage/bench/lib/scale-gates.mjs";
import { spawnBounded } from "../helpers/bounded-process.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const directory = makeTemporaryDirectory("wi-scale-switch-");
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

// A workflow file as GitHub reads it: the parsed YAML, the matrix of each job expanded, the `${{ matrix.* }}` of each name
// replaced. Reading the text with patterns approximates this, and a quoted name, a name that carries a `:`, an anchor or a
// matrix each defeated one pattern or another (RT5-M1). Anything that cannot be expanded to a literal throws: a name this
// test cannot compute is a name it cannot prove unique.
//
// The check run names GitHub gives (read off a real run of release.yml, RT6-L6), which `jobsOf` follows:
//   - a job: its `name`, else its id;
//   - a job with a matrix: its `name` with each `${{ matrix.* }}` replaced, one per combination; without a `name`,
//     `<id> (<value>, <value>)`;
//   - a job that calls a reusable workflow (`uses:`): `<caller name> / <callee job name>`, the callee's matrix expanded;
//   - a matrix job that an `if` (or a failed `needs`) skips: the name as written, with its `${{ matrix.* }}` unexpanded.
// A `name` that YAML does not read as a string (`name: 2024` is a number) cannot be compared, so it throws.
type Combination = Record<string, unknown>;
interface WorkflowJob {
  id: string;
  /** The check run names the job creates, as listed above, and the unexpanded name when a skipped matrix job is possible. */
  names: string[];
  condition: string | undefined;
  needs: boolean;
  /** It calls a reusable workflow (`uses:`). */
  reusable: boolean;
  /** It has a `strategy.matrix`. */
  matrix: boolean;
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

// The combinations of a `strategy.matrix`, as GitHub builds them: the product of its array keys, minus `exclude`; each
// `include` entry then adds its keys to every combination it does not contradict, or is a combination of its own.
function combinations(matrix: Record<string, unknown> | undefined): Combination[] {
  if (matrix === undefined) return [{}];
  const { include = [], exclude = [], ...axes } = matrix as { include?: Combination[]; exclude?: Combination[] };
  const keys = Object.keys(axes);
  let product: Combination[] = keys.length === 0 ? [] : [{}];
  for (const key of keys) {
    const values = axes[key];
    if (!Array.isArray(values)) throw new Error(`matrix.${key} is not a list: ${JSON.stringify(values)}`);
    product = product.flatMap((combination) => values.map((value) => ({ ...combination, [key]: value })));
  }
  product = product.filter(
    (combination) =>
      !exclude.some((omitted) => Object.entries(omitted).every(([key, value]) => same(combination[key], value))),
  );
  const added: Combination[] = [];
  for (const entry of include) {
    const fits = product.filter((combination) =>
      keys.every((key) => !(key in entry) || same(combination[key], entry[key])),
    );
    if (fits.length === 0) added.push(entry);
    else for (const combination of fits) Object.assign(combination, entry);
  }
  const all = [...product, ...added];
  if (all.length === 0) throw new Error("a matrix with no combination");
  return all;
}

function expandName(name: string, combination: Combination) {
  const literal = name.replace(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g, (_, key: string) => {
    if (!(key in combination)) throw new Error(`${name}: matrix.${key} is not a key of the matrix`);
    return String(combination[key]);
  });
  if (literal.includes("${{")) throw new Error(`The name "${name}" is not a literal after the matrix is expanded.`);
  return literal;
}

// `always()` runs the job whatever its needs did, with or without the `${{ }}` that GitHub allows around it.
const isAlways = (condition: string | undefined) => condition?.replace(/^\$\{\{\s*(.*?)\s*\}\}$/, "$1") === "always()";
// A job can be skipped by its own condition, or when its `needs` failed; `always()` runs it whatever happened.
const canBeSkipped = (condition: string | undefined, hasNeeds: boolean) =>
  !isAlways(condition) && (condition !== undefined || hasNeeds);

/** Reads a workflow file that a `uses: ./.github/workflows/<file>` names, by its file name. */
type ReadCallee = (file: string) => string;

function jobsOf(text: string, readCallee?: ReadCallee): WorkflowJob[] {
  const document = parse(text) as { jobs?: Record<string, Record<string, unknown>> };
  expect(document.jobs, "jobs: in a workflow").toBeDefined();
  return Object.entries(document.jobs!).map(([id, job]) => {
    const matrix = (job.strategy as { matrix?: Record<string, unknown> } | undefined)?.matrix;
    if (job.name !== undefined && typeof job.name !== "string")
      throw new Error(
        `The name of job ${id} is ${JSON.stringify(job.name)}, which YAML reads as a ${typeof job.name}.`,
      );
    const condition = job.if === undefined ? undefined : String(job.if).trim();
    const needs = job.needs;
    const hasNeeds = needs !== undefined && !(Array.isArray(needs) && needs.length === 0);
    const all = combinations(matrix);
    const named = job.name as string | undefined;
    const own =
      named === undefined
        ? matrix === undefined
          ? [id]
          : all.map((combination) => `${id} (${Object.values(combination).join(", ")})`)
        : all.map((combination) => expandName(named, combination));
    // A job that a condition or a failed `needs` skips is created with the name as written, matrix unexpanded.
    const skippedAs = matrix !== undefined && named !== undefined && canBeSkipped(condition, hasNeeds) ? [named] : [];
    let names = [...own, ...skippedAs];
    if (typeof job.uses === "string") {
      const callee = /^\.\/\.github\/workflows\/([\w.-]+\.ya?ml)$/.exec(job.uses)?.[1];
      if (callee === undefined || readCallee === undefined)
        throw new Error(`Job ${id} calls ${job.uses}, a workflow this test cannot read.`);
      names = own.flatMap((caller) =>
        jobsOf(readCallee(callee), readCallee).flatMap((inner) => inner.names.map((name) => `${caller} / ${name}`)),
      );
    }
    return {
      id,
      names,
      condition,
      needs: hasNeeds,
      reusable: typeof job.uses === "string",
      matrix: matrix !== undefined,
    };
  });
}

// A required check name is never skipped: for every name n and every event e that creates a check run of n on a commit, n
// runs in e or is not created in e. A job skipped by its own `if` is created, skipped, and GitHub counts it as success;
// so does one that its `needs` failed. Two things make that impossible, both checked on the parsed files (RT5-M1):
//   1. in a file with required names, a job has no condition that can skip it, and one with `needs` has `always()`;
//   2. the sets of names N(F) are pairwise disjoint: N(F) and N(G) share nothing for any two files F and G, and no file
//      has a name twice. GitHub documents that "required status checks only evaluate the latest check suite for each
//      workflow" and that "successful check statuses are success, skipped, and neutral" (Troubleshooting required status
//      checks): a name that two workflows can create is a name whose skipped run may stand for another workflow's failed
//      one, so two workflows never share a name. Names are literals after the matrix is expanded, so this is set
//      intersection, not pattern matching.
// A third: a required file calls no reusable workflow (`uses:`). The names of a called workflow's jobs are
// `<caller> / <callee>`, and a skip inside the callee is not a condition of this file, so rule 1 would not see it.
const skippable = (text: string) => jobsOf(text).filter((job) => canBeSkipped(job.condition, job.needs));

// The names that more than one check run would carry: twice in one file, or in two files.
function ambiguousNames(files: Record<string, string>) {
  const owners = new Map<string, string[]>();
  const readCallee: ReadCallee = (file) => {
    const text = files[file];
    if (text === undefined) throw new Error(`${file} is called by a workflow but is not among the workflow files.`);
    return text;
  };
  for (const [file, text] of Object.entries(files))
    for (const job of jobsOf(text, readCallee))
      for (const name of job.names) owners.set(name, [...(owners.get(name) ?? []), file]);
  return [...owners].filter(([, files]) => files.length > 1).map(([name, files]) => `${name}: ${files.join(", ")}`);
}

describe("the required check names are never skipped", () => {
  const required = [
    ["ci.yml", workflowCi],
    ["scale-bench.yml", workflow],
    ["equivalence.yml", workflowEquivalence],
  ] as const;
  const directory = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/.test(file));
  const texts = Object.fromEntries(files.map((file) => [file, readFileSync(join(directory, file), "utf8")]));
  const release = texts["release.yml"]!;

  it("reads every workflow file, and the three files with required names are among them", () => {
    expect(files).toEqual(expect.arrayContaining(required.map(([name]) => name)));
    expect(files).toEqual(expect.arrayContaining(["release.yml", "scale-bench-l.yml"]));
  });

  it("expands the matrix of every job to its literal names", () => {
    const names = Object.fromEntries(jobsOf(workflowCi).map((job) => [job.id, job.names]));
    expect(names["quality-part-ubuntu-latest"]).toEqual([
      "Quality (ubuntu-latest, rest)",
      "Quality (ubuntu-latest, performance)",
    ]);
    expect(names["storage-part-ubuntu-latest"]).toEqual([
      "Quality (ubuntu-latest, storage 1)",
      "Quality (ubuntu-latest, storage 2)",
      "Quality (ubuntu-latest, storage 3)",
    ]);
    expect(names["quality"]).toEqual(["Quality (ubuntu-latest)", "Quality (windows-latest)", "Quality (macos-latest)"]);
    expect(names["e2e-browser"]).toEqual(["E2E (chromium)", "E2E (firefox)", "E2E (webkit)"]);
    // `include` without axes: each entry is a combination.
    expect(jobsOf(texts["desktop-package.yml"]!).flatMap((job) => job.names)).toEqual([
      "Package (windows-x64)",
      "Package (macos-arm64)",
      "Package (macos-x64)",
    ]);
  });

  it.each(required)("no job of %s has a condition that can skip it, or a needs without always()", (_, text) => {
    expect(jobsOf(text).length).toBeGreaterThan(0);
    expect(skippable(text)).toEqual([]);
  });

  it.each(required)("%s calls no reusable workflow, and none of its matrix jobs has an if", (_, text) => {
    const jobs = jobsOf(text);
    expect(jobs.filter((job) => job.reusable).map((job) => job.id)).toEqual([]);
    expect(jobs.filter((job) => job.matrix && canBeSkipped(job.condition, false)).map((job) => job.id)).toEqual([]);
  });

  it("names the jobs as GitHub does: a called workflow as caller / callee, a skipped matrix job as written", () => {
    const readCallee: ReadCallee = (file) => texts[file]!;
    const release = Object.fromEntries(jobsOf(texts["release.yml"]!, readCallee).map((job) => [job.id, job.names]));
    expect(release["desktop-package"]).toEqual([
      "Desktop installers / Package (windows-x64)",
      "Desktop installers / Package (macos-arm64)",
      "Desktop installers / Package (macos-x64)",
    ]);
    // `if: needs.verify.outputs.verified != 'true'` can skip this job: then its check run is the template, unexpanded.
    expect(release["quality"]).toEqual([
      "Release quality (ubuntu-latest)",
      "Release quality (windows-latest)",
      "Release quality (macos-latest)",
      "Release quality (${{ matrix.os }})",
    ]);
    const unnamed = `jobs:\n  shard:\n    strategy:\n      matrix:\n        part: [a, b]\n        os: [x]\n    runs-on: x\n    steps: []\n`;
    expect(jobsOf(unnamed)[0]!.names).toEqual(["shard (a, x)", "shard (b, x)"]);
  });

  it("refuses a name that YAML does not read as a string, which it could not compare", () => {
    expect(() => jobsOf("jobs:\n  year:\n    name: 2024\n    runs-on: x\n    steps: []\n")).toThrow(
      /name of job year is 2024, which YAML reads as a number/,
    );
  });

  it("is red for a required file that calls a reusable workflow, and for a matrix job with an if", () => {
    const calls = workflowCi.replace(
      "\n  quality:\n",
      "\n  called:\n    uses: ./.github/workflows/desktop-smoke.yml\n  quality:\n",
    );
    expect(calls).not.toBe(workflowCi);
    expect(jobsOf(calls, (file) => texts[file]!).filter((job) => job.reusable)).toHaveLength(1);
    const gated = workflowCi.replace("  e2e-browser:\n", "  e2e-browser:\n    if: github.event_name == 'push'\n");
    expect(gated).not.toBe(workflowCi);
    expect(jobsOf(gated).filter((job) => job.matrix && canBeSkipped(job.condition, false))).toHaveLength(1);
  });

  it("gives every check run of every workflow file a name of its own: the sets of names are pairwise disjoint", () => {
    expect(ambiguousNames(texts)).toEqual([]);
  });

  it("is red for a job of the M file that a condition gates, and for one with needs and no always()", () => {
    const gated = workflow.replace("  scale-m:\n", "  scale-m:\n    if: github.event_name == 'push'\n");
    expect(gated).not.toBe(workflow);
    expect(skippable(gated)).toHaveLength(1);
    const dependent = workflow.replace("  scale-m:\n", "  scale-m:\n    needs: wal-limit\n");
    expect(dependent).not.toBe(workflow);
    expect(skippable(dependent)).toHaveLength(1);
    const always = workflow.replace("  scale-m:\n", "  scale-m:\n    needs: wal-limit\n    if: ${{ always() }}\n");
    expect(skippable(always)).toEqual([]);
  });

  // The three mutations that the patterns of the first version missed (RT5-M1), and the ones it caught.
  const named = (file: string, from: string, to: string) => {
    expect(texts[file], file).toContain(from);
    return { ...texts, [file]: texts[file]!.replace(from, to) };
  };
  it.each([
    [
      "a required name in double quotes in another file",
      named("release.yml", "name: Release quality (${{ matrix.os }})", 'name: "Quality (${{ matrix.os }})"'),
      "Quality (ubuntu-latest): ci.yml, release.yml",
    ],
    [
      "a required name in single quotes, with a condition that skips it, in another file",
      named("release.yml", "name: Production dependency audit (verified commit)", "name: 'Storage (Node 26)'"),
      "Storage (Node 26): ci.yml, release.yml",
    ],
    [
      "the M job renamed to a name of ci.yml: two required files with the same name",
      named("scale-bench.yml", "name: Scale tiers S and M", "name: Storage (Node 26)"),
      "Storage (Node 26): ci.yml, scale-bench.yml",
    ],
    [
      "a name with a colon (which YAML makes quote) that equals one of ci.yml",
      named("release.yml", "name: Release E2E (${{ matrix.browser }})", 'name: "E2E (${{ matrix.browser }})"'),
      "E2E (chromium): ci.yml, release.yml",
    ],
    [
      "the same name twice in one file",
      named("scale-bench.yml", "name: WAL size limit", "name: Scale tiers S and M"),
      "Scale tiers S and M: scale-bench.yml, scale-bench.yml",
    ],
  ])("is red for %s", (_, mutated, expected) => {
    expect(ambiguousNames(mutated)).toContain(expected);
  });

  it("is red for a name it cannot expand, not green", () => {
    const unknown = {
      ...texts,
      "release.yml": release.replace("name: Desktop smoke", "name: Smoke ${{ github.sha }}"),
    };
    expect(() => ambiguousNames(unknown)).toThrow(/is not a literal/);
    const missingKey = {
      ...texts,
      "release.yml": release.replace("name: Release E2E (${{ matrix.browser }})", "name: E2E ${{ matrix.shard }}"),
    };
    expect(() => ambiguousNames(missingKey)).toThrow(/is not a key of the matrix/);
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
