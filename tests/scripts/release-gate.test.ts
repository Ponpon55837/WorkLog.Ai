import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { GATE_STATES, releaseDecision, selectCiRun, selectCiRunFromText } from "../../scripts/release-gate.mjs";

const SHA = "abc";
const REPO = "o/r";
const GATE = join(__dirname, "..", "..", "scripts", "release-gate.mjs");
const RELEASE_WORKFLOW = readFileSync(join(__dirname, "..", "..", ".github", "workflows", "release.yml"), "utf8");
const target = { sha: SHA, repo: REPO };

interface RunOverrides {
  id: number;
  run_number: number;
  run_attempt?: number;
  status?: string;
  conclusion?: string | null;
  head_sha?: string;
  head_branch?: string;
  event?: string;
  repo?: string;
}

function run(overrides: RunOverrides) {
  return {
    run_attempt: 1,
    head_sha: SHA,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    ...overrides,
    head_repository: { full_name: overrides.repo ?? REPO },
  };
}

function answer(runs: unknown[], totalCount = runs.length) {
  return { total_count: totalCount, workflow_runs: runs };
}

function gate(runs: unknown[], totalCount?: number) {
  return selectCiRun(answer(runs, totalCount), target);
}

describe("release gate: newest CI push run on main for one commit", () => {
  it("A: an older green run does not hide a newer failed run", () => {
    const older = run({ id: 1001, run_number: 10 });
    const newer = run({ id: 1002, run_number: 11, conclusion: "failure" });
    expect(gate([older, newer])).toEqual({ state: GATE_STATES.notGreen, runId: 1002 });
    // A2: the answer's row order carries no meaning.
    expect(gate([newer, older])).toEqual({ state: GATE_STATES.notGreen, runId: 1002 });
  });

  it("A3: picks by run_number, not by id or row position", () => {
    const newerButLowerId = run({ id: 900, run_number: 11, conclusion: "failure" });
    const olderButHigherId = run({ id: 1001, run_number: 10 });
    expect(gate([olderButHigherId, newerButLowerId])).toEqual({ state: GATE_STATES.notGreen, runId: 900 });
  });

  it("B: a newer run that is still going is pending, not the older green", () => {
    const result = gate([
      run({ id: 1001, run_number: 10 }),
      run({ id: 1002, run_number: 11, status: "in_progress", conclusion: null }),
    ]);
    expect(result).toEqual({ state: GATE_STATES.pending, runId: 1002 });
  });

  it("K: a newer queued run is pending", () => {
    const result = gate([
      run({ id: 1002, run_number: 11, status: "queued", conclusion: null }),
      run({ id: 1001, run_number: 10 }),
    ]);
    expect(result).toEqual({ state: GATE_STATES.pending, runId: 1002 });
  });

  it("C: a re-run that failed shows as one row with its newest attempt and is not green", () => {
    expect(gate([run({ id: 1001, run_number: 10, run_attempt: 2, conclusion: "failure" })])).toEqual({
      state: GATE_STATES.notGreen,
      runId: 1001,
    });
  });

  it("C2: a re-run in progress is pending", () => {
    const result = gate([run({ id: 1001, run_number: 10, run_attempt: 2, status: "in_progress", conclusion: null })]);
    expect(result).toEqual({ state: GATE_STATES.pending, runId: 1001 });
  });

  it("C3: status wins over a stale conclusion of success", () => {
    const result = gate([
      run({ id: 1001, run_number: 10, run_attempt: 2, status: "in_progress", conclusion: "success" }),
    ]);
    expect(result).toEqual({ state: GATE_STATES.pending, runId: 1001 });
  });

  it("D: text that is not JSON, or an empty answer after a failed gh call, is a failed query", () => {
    expect(selectCiRunFromText("not json", target)).toEqual({ state: GATE_STATES.queryFailed, runId: null });
    expect(selectCiRunFromText("", target)).toEqual({ state: GATE_STATES.queryFailed, runId: null });
  });

  it("D2: JSON of the wrong shape is a failed query", () => {
    for (const body of [null, 7, {}, { workflow_runs: {} }, { total_count: 1, workflow_runs: [null] }]) {
      expect(selectCiRun(body, target)).toEqual({ state: GATE_STATES.queryFailed, runId: null });
    }
    expect(gate([run({ id: 1001, run_number: Number.NaN })])).toEqual({ state: GATE_STATES.queryFailed, runId: null });
    // An applicable run without an integer id cannot be named in the answer, so the gate does not guess.
    for (const id of [undefined, null, "1001", 1.5]) {
      expect(gate([run({ id: id as number, run_number: 10 })])).toEqual({
        state: GATE_STATES.queryFailed,
        runId: null,
      });
    }
  });

  it("E: no run at all", () => {
    expect(gate([])).toEqual({ state: GATE_STATES.noRun, runId: null });
  });

  it("F: a newer cancelled run is not green", () => {
    const result = gate([
      run({ id: 1001, run_number: 10 }),
      run({ id: 1002, run_number: 11, conclusion: "cancelled" }),
    ]);
    expect(result).toEqual({ state: GATE_STATES.notGreen, runId: 1002 });
  });

  it("F2: every conclusion other than success is not green", () => {
    for (const conclusion of [
      "failure",
      "cancelled",
      "skipped",
      "timed_out",
      "neutral",
      "action_required",
      "stale",
      null,
    ]) {
      expect(gate([run({ id: 1001, run_number: 10, conclusion })]).state).toBe(GATE_STATES.notGreen);
    }
  });

  it("G: one green run", () => {
    expect(gate([run({ id: 1001, run_number: 10 })])).toEqual({ state: GATE_STATES.green, runId: 1001 });
  });

  it("H: runs of another commit, branch, event or repository never count, green or not", () => {
    const foreign = [
      run({ id: 1005, run_number: 14, head_sha: "other" }),
      run({ id: 1006, run_number: 15, head_branch: "feature" }),
      run({ id: 1007, run_number: 16, event: "pull_request" }),
      run({ id: 1008, run_number: 17, repo: "fork/r" }),
    ];
    expect(gate([...foreign, run({ id: 1002, run_number: 11, conclusion: "failure" })])).toEqual({
      state: GATE_STATES.notGreen,
      runId: 1002,
    });
    expect(gate(foreign)).toEqual({ state: GATE_STATES.noRun, runId: null });
    expect(gate([...foreign, run({ id: 1001, run_number: 10 })])).toEqual({ state: GATE_STATES.green, runId: 1001 });
  });

  it("I: an answer cut short (total_count above the row count) is a failed query, even if the rows look green", () => {
    expect(gate([run({ id: 1001, run_number: 10 })], 101)).toEqual({ state: GATE_STATES.queryFailed, runId: null });
  });

  it("J: an older run re-run to green does not outrank a newer failed run", () => {
    const olderRerunGreen = run({ id: 1001, run_number: 10, run_attempt: 2 });
    const newerFailed = run({ id: 1002, run_number: 11, conclusion: "failure" });
    expect(gate([olderRerunGreen, newerFailed])).toEqual({ state: GATE_STATES.notGreen, runId: 1002 });
  });

  it("J2: an older run being re-run does not block a newer green run", () => {
    const result = gate([
      run({ id: 1002, run_number: 11 }),
      run({ id: 1001, run_number: 10, run_attempt: 2, status: "in_progress", conclusion: null }),
    ]);
    expect(result).toEqual({ state: GATE_STATES.green, runId: 1002 });
  });
});

describe("release gate: one action table for both release entries", () => {
  it.each([
    ["green", "create-tag", "reuse"],
    ["green", "publish", "reuse"],
    ["pending", "create-tag", "refuse"],
    ["pending", "publish", "refuse"],
    ["not-green", "create-tag", "refuse"],
    ["not-green", "publish", "refuse"],
    ["query-failed", "create-tag", "refuse"],
    ["query-failed", "publish", "refuse"],
    ["no-run", "create-tag", "refuse"],
    ["no-run", "publish", "full-check"],
  ])("%s at %s: %s", (state, entry, action) => {
    expect(releaseDecision(state, entry).action).toBe(action);
  });

  it.each([
    ["create-tag", "pending", /Wait .*re-run the failed jobs/],
    ["publish", "pending", /Wait .*re-run the failed jobs/],
    ["create-tag", "not-green", /Fix or re-run .*re-run the failed jobs/],
    ["publish", "not-green", /Fix or re-run .*re-run the failed jobs/],
    ["create-tag", "query-failed", /later.*re-run the failed jobs/],
    ["publish", "query-failed", /later.*re-run the failed jobs/],
    ["create-tag", "no-run", /Wait .*re-run the failed jobs.*push the tag yourself/],
  ])("the refusal at %s for %s says how to recover", (entry, state, recovery) => {
    expect(releaseDecision(state, entry).recovery).toMatch(recovery);
  });

  it("an unknown entry or state is a broken caller, not an answer", () => {
    for (const [state, entry] of [
      ["green", "other"],
      ["other", "publish"],
      ["green", "toString"],
    ]) {
      expect(() => releaseDecision(state, entry)).toThrow();
    }
  });
});

describe("release gate command line", () => {
  function cli(input: string, entry = "publish") {
    const result = spawnSync(process.execPath, [GATE, entry], {
      input,
      encoding: "utf8",
      env: { ...process.env, SHA, REPO },
    });
    return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
  }

  it.each(["create-tag", "publish"])("an older green run does not release a newer failed one at %s", (entry) => {
    const runs = [run({ id: 1001, run_number: 10 }), run({ id: 1002, run_number: 11, conclusion: "failure" })];
    const result = cli(JSON.stringify(answer(runs)), entry);
    expect(result).toMatchObject({ status: 0, stdout: "not-green 1002 refuse" });
    expect(result.stderr).toContain("re-run the failed jobs");
  });

  it("exits non-zero without an answer for an unknown or missing entry", () => {
    for (const entry of ["other", ""]) {
      const result = cli(JSON.stringify(answer([])), entry);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
    }
  });

  it("reports a failed query on stdout and exits 0 for empty, non-JSON and truncated input", () => {
    const failed = { status: 0, stdout: "query-failed - refuse" };
    expect(cli("")).toMatchObject(failed);
    expect(cli("not json")).toMatchObject(failed);
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10 })], 101)))).toMatchObject(failed);
  });

  it("prints state, run id and action for each answer, always with exit code 0", () => {
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10 })])))).toEqual({
      status: 0,
      stdout: "green 1001 reuse",
      stderr: "",
    });
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10, conclusion: "failure" })])))).toMatchObject({
      status: 0,
      stdout: "not-green 1001 refuse",
    });
    expect(cli(JSON.stringify(answer([])))).toEqual({ status: 0, stdout: "no-run - full-check", stderr: "" });
    expect(cli(JSON.stringify(answer([])), "create-tag")).toMatchObject({ status: 0, stdout: "no-run - refuse" });
  });
});

// These read release.yml as text, so they pin the shape of the glue around the gate, not its run-time behavior; the gate's
// behavior is pinned by the tests above, and the glue runs for real on each release.
describe("release.yml uses the gate and never swallows its exit code", () => {
  const invocations = RELEASE_WORKFLOW.split("\n").filter((line) => line.includes("node scripts/release-gate.mjs"));

  it("calls the gate exactly twice (create-tag and verify) and no call is followed by a fallback", () => {
    expect(invocations).toHaveLength(2);
    for (const line of invocations) {
      expect(line).not.toContain("||");
    }
    // verify tests the exit code explicitly and fails the job.
    expect(RELEASE_WORKFLOW).toMatch(
      /if ! gate=\$\(printf '%s' "\$body" \| node scripts\/release-gate\.mjs publish\); then\n\s+echo [^\n]+\n\s+exit 1\n\s+fi/,
    );
  });

  it("no longer filters CI runs by status=completed or by a successful conclusion in jq", () => {
    expect(RELEASE_WORKFLOW).not.toContain("status=completed");
    expect(RELEASE_WORKFLOW).not.toMatch(/workflow_runs\[\][^\n]*conclusion == "success"/);
  });

  it("each job names its own entry and reads the action, never comparing a state itself", () => {
    const jobs = parse(RELEASE_WORKFLOW).jobs;
    for (const [job, entry] of [
      ["create-tag", "create-tag"],
      ["verify", "publish"],
    ]) {
      const script: string = jobs[job!].steps.map((step: { run?: string }) => step.run ?? "").join("\n");
      expect(script).toContain(`node scripts/release-gate.mjs ${entry})`);
      expect(script).toContain('read -r _ run_id action <<< "$gate"');
      // Outside comments and the grammar line, no state name and no state variable appears.
      const code = script.split("\n").filter((line) => !line.trim().startsWith("#") && !line.includes('"$gate" =~'));
      expect(code.join("\n")).not.toMatch(
        /\$\{?state\b|\b(green|pending|not-green|no-run|query-failed)\)|[=!]=? "?(green|pending|not-green|no-run|query-failed)\b/,
      );
    }
  });

  it("each job that runs the gate has a Node.js pinned to a full version set up before it, and verify checks out only the gate file", () => {
    const verifyStart = RELEASE_WORKFLOW.indexOf("  verify:\n");
    const verify = RELEASE_WORKFLOW.slice(verifyStart, RELEASE_WORKFLOW.indexOf("  audit:\n"));
    const createTag = RELEASE_WORKFLOW.slice(RELEASE_WORKFLOW.indexOf("  create-tag:\n"), verifyStart);
    for (const job of [createTag, verify]) {
      expect(job.indexOf("actions/setup-node@")).toBeGreaterThan(-1);
      expect(job.indexOf("actions/setup-node@")).toBeLessThan(job.indexOf("node scripts/release-gate.mjs"));
      // A full X.Y.Z, never a bare major that resolves to whatever the runner cached; that it is the range's lower bound is tests/server/node-range.test.ts's check.
      expect(job).toMatch(/node-version: \d+\.\d+\.\d+\n/);
    }
    // The gate and the one file it imports; anything else it starts to import has to be listed here too.
    expect(verify).toMatch(/sparse-checkout: \|\n\s+scripts\/release-gate\.mjs\n\s+scripts\/main-module\.mjs\n/);
    expect(verify).toContain("persist-credentials: false");
  });

  it("both jobs check the whole answer against its grammar with exit 1 before reading it", () => {
    const guard =
      'if ! [[ "$gate" =~ ^((green|pending|not-green)\\ [0-9]+|(no-run|query-failed)\\ -)\\ (reuse|full-check|refuse)$ ]]; then';
    const guards = RELEASE_WORKFLOW.split(guard).slice(1);
    expect(guards).toHaveLength(2);
    for (const rest of guards) {
      expect(rest).toMatch(/^\n\s+echo [^\n]+ >&2\n\s+exit 1\n\s+fi\n\s+read -r _ run_id action <<< "\$gate"\n/);
    }
  });

  it("create-tag tags only on reuse; verify skips the checks only after the job set, and refuses by failing", () => {
    const jobs = parse(RELEASE_WORKFLOW).jobs;
    const createTag: string = jobs["create-tag"].steps.at(-1).run;
    expect(createTag).toMatch(/if \[ "\$action" != "reuse" \]; then\n\s+exit 1\n\s*fi\n/);
    expect(createTag.indexOf('"$action"')).toBeLessThan(createTag.indexOf("git tag -a"));
    const verify: string = jobs.verify.steps.at(-1).run;
    expect(verify).toMatch(
      /case "\$action" in\n\s*reuse\) ;;\n\s*full-check\)\n[^\n]*\n\s*exit 0\n\s*;;\n\s*\*\) exit 1 ;;\n\s*esac\n/,
    );
    expect(verify.indexOf("runs/$run_id/jobs")).toBeGreaterThan(verify.indexOf("esac"));
  });
});

// A job skipped on purpose (create-tag on a tag push) skips every descendant whose `if` has no status function, all the
// way down the `needs` graph (actions/runner#491).
describe("release.yml job graph", () => {
  interface Job {
    needs?: string | string[];
    if?: string;
  }
  type Result = "success" | "failure" | "skipped" | "cancelled";
  interface Scenario {
    event: "push" | "workflow_dispatch";
    verified?: boolean;
    fails?: string;
    cancelled?: boolean;
  }

  const jobs: Record<string, Job> = parse(RELEASE_WORKFLOW).jobs;
  const needsOf = (id: string): string[] => [jobs[id]!.needs ?? []].flat();
  const ancestorsOf = (id: string): string[] => needsOf(id).flatMap((need) => [need, ...ancestorsOf(need)]);
  const conditionOf = (id: string) => (jobs[id]!.if ?? "").replace(/^\$\{\{|\}\}$/g, "").trim();
  const exposed = Object.keys(jobs).filter((id) => ancestorsOf(id).some((ancestor) => jobs[ancestor]!.if));

  it("every job below a skippable one overrides the implicit success() and checks each direct need", () => {
    expect(exposed).toContain("publish");
    for (const id of exposed) {
      expect(conditionOf(id), id).toContain("!cancelled()");
      for (const need of needsOf(id)) {
        expect(conditionOf(id), `${id} needs ${need}`).toContain(`needs.${need}.result`);
      }
      if (needsOf(id).includes("verify")) {
        expect(conditionOf(id), id).toContain("needs.verify.result == 'success'");
      }
    }
  });

  // The subset of GitHub's expressions that release.yml uses; without a status function a job also needs every ancestor
  // to have succeeded.
  function ran(scenario: Scenario): string[] {
    const results = new Map<string, Result>();
    const resultOf = (id: string): Result => {
      const known = results.get(id);
      if (known) {
        return known;
      }
      needsOf(id).forEach(resultOf);
      const condition = conditionOf(id);
      const implicit = !condition.includes("cancelled()");
      let runs = !implicit || (!scenario.cancelled && ancestorsOf(id).every((other) => resultOf(other) === "success"));
      if (runs && condition) {
        const source = condition
          .replace(/cancelled\(\)/g, String(scenario.cancelled ?? false))
          .replace(/needs\.([\w-]+)\.result/g, (_, need: string) => `"${resultOf(need)}"`)
          .replace(/needs\.verify\.outputs\.verified/g, `"${scenario.verified ?? false}"`)
          .replace(/github\.event_name/g, `"${scenario.event}"`);
        runs = new Function(`return (${source});`)() === true;
      }
      const result = !runs ? "skipped" : scenario.fails === id ? "failure" : "success";
      results.set(id, result);
      return result;
    };
    return Object.keys(jobs).filter((id) => resultOf(id) !== "skipped");
  }

  const ALWAYS = ["prepare", "verify", "desktop-package", "desktop-smoke", "publish"];

  it.each(["push", "workflow_dispatch"] as const)("a %s release reaches publish through either check path", (event) => {
    const tagger = event === "workflow_dispatch" ? ["create-tag"] : [];
    expect(ran({ event, verified: true }).sort()).toEqual([...ALWAYS, ...tagger, "audit"].sort());
    expect(ran({ event, verified: false }).sort()).toEqual([...ALWAYS, ...tagger, "quality", "e2e-browser"].sort());
  });

  it("a refused release, a failed tag job and a cancelled run start nothing further", () => {
    for (const event of ["push", "workflow_dispatch"] as const) {
      const tagger = event === "workflow_dispatch" ? ["create-tag"] : [];
      // verify writes verified=false before it asks the gate, so a refusal leaves that output behind.
      expect(ran({ event, fails: "verify" }).sort()).toEqual(["prepare", ...tagger, "verify"].sort());
      expect(ran({ event, cancelled: true })).toEqual([]);
    }
    expect(ran({ event: "workflow_dispatch", fails: "create-tag" })).toEqual(["prepare", "create-tag"]);
  });

  it.each(["audit", "quality", "e2e-browser", "desktop-package", "desktop-smoke"])(
    "a failed %s stops publish",
    (id) => {
      expect(ran({ event: "push", verified: id === "audit", fails: id })).not.toContain("publish");
    },
  );
});
