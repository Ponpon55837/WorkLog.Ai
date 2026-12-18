#!/usr/bin/env node
// Decides whether the newest CI push run on main for one commit is green. Release workflow only; Node built-ins only,
// and only APIs that exist on any Node 18+, so the Detect-verified-commit job needs nothing but this one file.
//
// Input (stdin): the JSON answer of `GET /repos/{repo}/actions/workflows/ci.yml/runs?head_sha=..&event=push&branch=main&per_page=100`
// (no `status=` filter: a newer run that is still going must stay visible). Env: SHA, REPO.
// Output (stdout), exactly one of: "green|pending|not-green <integer run id>" or "no-run|query-failed -". Exit code 0 for every state.
// A non-zero exit code only means this script itself is broken; the workflow must fail on it and never swallow it.
//
// Rule: candidates = runs with this head_sha, head_branch main, event push, head repository REPO.
// Selected run = argmax run_number over the candidates (one linear scan, O(k), k <= 100).
// green <=> status completed and conclusion success. A re-run keeps its run_number and the list shows only its newest attempt.
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const GATE_STATES = Object.freeze({
  green: "green",
  pending: "pending",
  notGreen: "not-green",
  noRun: "no-run",
  queryFailed: "query-failed",
});

/**
 * @param {unknown} response parsed list-workflow-runs answer (anything else is a failed query)
 * @param {{ sha: string, repo: string }} target
 * @returns {{ state: string, runId: number | null }}
 */
export function selectCiRun(response, { sha, repo }) {
  const failed = { state: GATE_STATES.queryFailed, runId: null };
  const runs = response?.workflow_runs;
  // total_count is the server-side match count: more than the rows we got means the page was cut short.
  if (!Array.isArray(runs) || response.total_count !== runs.length) {
    return failed;
  }
  let selected = null;
  for (const run of runs) {
    if (run === null || typeof run !== "object") {
      return failed;
    }
    const applicable =
      run.head_sha === sha &&
      run.head_branch === "main" &&
      run.event === "push" &&
      run.head_repository?.full_name === repo;
    if (!applicable) {
      continue;
    }
    // Both numbers are integers on GitHub; anything else is not an answer this gate understands.
    if (!Number.isInteger(run.run_number) || !Number.isInteger(run.id)) {
      return failed;
    }
    if (selected === null || run.run_number > selected.run_number) {
      selected = run;
    }
  }
  if (selected === null) {
    return { state: GATE_STATES.noRun, runId: null };
  }
  if (selected.status !== "completed") {
    return { state: GATE_STATES.pending, runId: selected.id };
  }
  return { state: selected.conclusion === "success" ? GATE_STATES.green : GATE_STATES.notGreen, runId: selected.id };
}

/** Same as selectCiRun, for raw text; text that is not JSON is a failed query (an empty string is how the workflow reports a failed gh call). */
export function selectCiRunFromText(text, target) {
  let response;
  try {
    response = JSON.parse(text);
  } catch {
    return { state: GATE_STATES.queryFailed, runId: null };
  }
  return selectCiRun(response, target);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { state, runId } = selectCiRunFromText(readFileSync(0, "utf8"), {
    sha: process.env.SHA ?? "",
    repo: process.env.REPO ?? "",
  });
  console.log(`${state} ${runId ?? "-"}`);
}
