// scale-bench.yml's triggers, concurrency group and L switch, read from the workflow file and run as GitHub runs them
// (#659, CI ruling 2026-12-11, points 1 and 7): no paths filter, no push cancels another, every integration push runs L.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { JOB_TIERS, jobTierProblems } from "../../packages/storage/bench/lib/scale-gates.mjs";

const workflow = readFileSync(
  fileURLToPath(new URL("../../.github/workflows/scale-bench.yml", import.meta.url)),
  "utf8",
);
const lines = workflow.split("\n");
const integrationRef = "refs/heads/claude/backend-redesign-1.8";
const directories: string[] = [];

interface Context {
  event_name: string;
  ref: string;
  run_id: number;
  message?: string;
  inputs_tier?: string;
  scale_l?: string;
}

function indentOf(line: string) {
  return line.length - line.trimStart().length;
}

function isContent(line: string) {
  return line.trim() !== "" && !line.trimStart().startsWith("#");
}

// The lines under the first line matching `header`, up to the next content line indented no deeper than the header.
function blockAfter(header: RegExp, from = 0) {
  const start = lines.findIndex((line, index) => index >= from && header.test(line));
  expect(start, `${header} in scale-bench.yml`).toBeGreaterThanOrEqual(0);
  const depth = indentOf(lines[start]!);
  const end = lines.findIndex((line, index) => index > start && isContent(line) && indentOf(line) <= depth);
  return { start, body: lines.slice(start + 1, end === -1 ? undefined : end) };
}

// GitHub's expression syntax limited to what a group uses: context names, string literals, ==, && and ||.
function evaluate(expression: string, context: Context) {
  const values: Record<string, string | number> = {
    "github.event_name": context.event_name,
    "github.ref": context.ref,
    "github.run_id": context.run_id,
    "inputs.tier": context.inputs_tier ?? "",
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

function concurrencyGroup(context: Context) {
  const group = blockAfter(/^concurrency:/).body.find((line) => line.trimStart().startsWith("group:"));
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
  const result = spawnSync("bash", ["-e", "-c", script.join("\n")], {
    encoding: "utf8",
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

// The tiers an event runs: M when the job of the M tier runs, L when the job of the L tier does.
function tiersRun(context: Context) {
  const scaleL = lSwitch(context).replace("scale_l=", "");
  const full = { ...context, scale_l: scaleL };
  const runs = (job: string) => evaluate(jobCondition(job), full) === "true";
  return [...(runs("scale-m") ? ["M"] : []), ...(runs("scale-l") ? ["L"] : [])];
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("scale-bench.yml", () => {
  it("has no paths filter on push or pull_request", () => {
    const on = blockAfter(/^on:/).body;
    for (const event of ["push", "pull_request"]) {
      expect(
        on.some((line) => new RegExp(`^ {2}${event}:`).test(line)),
        event,
      ).toBe(true);
    }
    expect(on.filter((line) => /\bpaths(-ignore)?\s*:/.test(line))).toEqual([]);
  });

  it("puts every push in its own concurrency group; a pull request's newer run replaces its older one", () => {
    const push = { event_name: "push", ref: integrationRef };
    expect(concurrencyGroup({ ...push, run_id: 101 })).not.toBe(concurrencyGroup({ ...push, run_id: 102 }));
    expect(concurrencyGroup({ ...push, run_id: 101 })).toContain("101");
    const card = { event_name: "push", ref: `${integrationRef}-scale` };
    expect(concurrencyGroup({ ...card, run_id: 101 })).not.toBe(concurrencyGroup({ ...card, run_id: 102 }));
    const pullRequest = { event_name: "pull_request", ref: "refs/pull/7/merge" };
    expect(concurrencyGroup({ ...pullRequest, run_id: 101 })).toBe(concurrencyGroup({ ...pullRequest, run_id: 102 }));
    expect(concurrencyGroup({ ...pullRequest, run_id: 101 })).not.toBe(
      concurrencyGroup({ ...pullRequest, ref: "refs/pull/8/merge", run_id: 101 }),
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

  it("gates every L part on the switch", () => {
    const gated = lines.filter((line) => line.includes("needs.switch.outputs.scale_l == 'true'"));
    expect(gated).toHaveLength(3);
  });

  // What each event owes (docs/testing.md, "規模基準"): the items of the tiers it runs, so an event that should have run
  // a tier and did not is a wrong version of this file. A pull request owes M, an integration push M and L.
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
    ["a dispatch of S,M", { event_name: "workflow_dispatch", ref: integrationRef, inputs_tier: "S,M" }, ["M"]],
    ["a dispatch of S,L", { event_name: "workflow_dispatch", ref: integrationRef, inputs_tier: "S,L" }, ["L"]],
  ])("runs the tiers of its event: %s", (_, context, expected) => {
    expect(tiersRun({ ...context, run_id: 1 })).toEqual(expected);
  });
});

// The tiers a job measures are what its `--tier=` says; the table in lib/scale-gates.mjs is what it owes. The two are
// compared here from the file, so a job edited to measure less is red before it runs (a run of the wrong version also
// fails in the bench itself, by GITHUB_JOB).
describe("scale-bench.yml owes the tiers of its table", () => {
  const tiersOfJob = (text: string, job: string) => {
    const jobLines = text.split("\n");
    const start = jobLines.findIndex((line) => new RegExp(`^ {2}${job}:`).test(line));
    expect(start, `${job} in scale-bench.yml`).toBeGreaterThanOrEqual(0);
    const end = jobLines.findIndex((line, index) => index > start && /^ {2}[\w-]+:/.test(line));
    const found = jobLines
      .slice(start, end === -1 ? undefined : end)
      .flatMap((line) => /test:performance:scale .*--tier=([A-Z,]+)/.exec(line)?.[1] ?? []);
    expect(found, `${job}'s --tier`).toHaveLength(1);
    return found[0]!.split(",");
  };

  it.each(Object.keys(JOB_TIERS))("the job %s measures at least its tiers", (job) => {
    expect(jobTierProblems(job, tiersOfJob(workflow, job))).toEqual([]);
  });

  it("is red for the M job changed to --tier=S", () => {
    const wrong = workflow.replace("--tier=S,M --report=scale-report-m.json", "--tier=S --report=scale-report-m.json");
    expect(wrong).not.toBe(workflow);
    expect(jobTierProblems("scale-m", tiersOfJob(wrong, "scale-m"))).toEqual([expect.stringContaining("missing M")]);
  });

  it("is red for the L job changed to --tier=S,M", () => {
    const wrong = workflow.replace(
      "--tier=S,L --report=scale-report-l.json",
      "--tier=S,M --report=scale-report-l.json",
    );
    expect(jobTierProblems("scale-l", tiersOfJob(wrong, "scale-l"))).toEqual([expect.stringContaining("missing L")]);
  });
});
