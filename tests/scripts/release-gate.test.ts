import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GATE_STATES, selectCiRun, selectCiRunFromText } from "../../scripts/release-gate.mjs";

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

describe("release gate command line", () => {
  function cli(input: string) {
    const result = spawnSync(process.execPath, [GATE], {
      input,
      encoding: "utf8",
      env: { ...process.env, SHA, REPO },
    });
    return { status: result.status, stdout: result.stdout.trim() };
  }

  it("reports a failed query on stdout and exits 0 for empty, non-JSON and truncated input", () => {
    expect(cli("")).toEqual({ status: 0, stdout: "query-failed -" });
    expect(cli("not json")).toEqual({ status: 0, stdout: "query-failed -" });
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10 })], 101)))).toEqual({
      status: 0,
      stdout: "query-failed -",
    });
  });

  it("prints state and run id for each answer, always with exit code 0", () => {
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10 })])))).toEqual({
      status: 0,
      stdout: "green 1001",
    });
    expect(cli(JSON.stringify(answer([run({ id: 1001, run_number: 10, conclusion: "failure" })])))).toEqual({
      status: 0,
      stdout: "not-green 1001",
    });
    expect(cli(JSON.stringify(answer([])))).toEqual({ status: 0, stdout: "no-run -" });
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
      /if ! gate=\$\(printf '%s' "\$body" \| node scripts\/release-gate\.mjs\); then\n\s+echo [^\n]+\n\s+exit 1\n\s+fi/,
    );
  });

  it("no longer filters CI runs by status=completed or by a successful conclusion in jq", () => {
    expect(RELEASE_WORKFLOW).not.toContain("status=completed");
    expect(RELEASE_WORKFLOW).not.toMatch(/workflow_runs\[\][^\n]*conclusion == "success"/);
  });

  it("only a green state proceeds in both jobs", () => {
    expect(RELEASE_WORKFLOW.match(/\[ "\$state" != "green" \]/g)).toHaveLength(2);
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
    const guard = 'if ! [[ "$gate" =~ ^((green|pending|not-green)\\ [0-9]+|(no-run|query-failed)\\ -)$ ]]; then';
    const guards = RELEASE_WORKFLOW.split(guard).slice(1);
    expect(guards).toHaveLength(2);
    for (const rest of guards) {
      expect(rest).toMatch(/^\n\s+echo [^\n]+ >&2\n\s+exit 1\n\s+fi\n\s+read -r state run_id <<< "\$gate"\n/);
    }
  });

  it("verify reaches the job-set check only when the state is green", () => {
    const verify = RELEASE_WORKFLOW.slice(
      RELEASE_WORKFLOW.indexOf("  verify:\n"),
      RELEASE_WORKFLOW.indexOf("  audit:\n"),
    );
    const notGreen = verify.indexOf('if [ "$state" != "green" ]; then');
    const jobs = verify.indexOf("runs/$run_id/jobs");
    expect(notGreen).toBeGreaterThan(-1);
    expect(jobs).toBeGreaterThan(notGreen);
    expect(verify).toMatch(/if \[ "\$state" != "green" \]; then\n[^\n]*\n\s+exit 0\n\s+fi\n/);
    expect(verify).not.toMatch(/\$state" != "(pending|not-green|no-run|query-failed)"/);
  });
});
