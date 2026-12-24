#!/usr/bin/env node
// Decides what the newest CI push run on main for one commit allows at each release entry. Release workflow only; Node
// built-ins only, and main-module.mjs, so the Detect-verified-commit job needs those two files only.
//
// Input (stdin): the JSON answer of `GET /repos/{repo}/actions/workflows/ci.yml/runs?head_sha=..&event=push&branch=main&per_page=100`
// (no `status=` filter: a newer run that is still going must stay visible). Env: SHA, REPO.
// Argument: the entry, create-tag or publish.
// Output (stdout): "green|pending|not-green <integer run id> <action>" or "no-run|query-failed - <action>", with action one of
// reuse, full-check, refuse; a refusal also says on stderr how to recover. Exit code 0 for every state.
// A non-zero exit code only means this script itself is broken; the workflow must fail on it and never swallow it.
//
// Rule: candidates = runs with this head_sha, head_branch main, event push, head repository REPO.
// Selected run = argmax run_number over the candidates (one linear scan, O(k), k <= 100).
// green <=> status completed and conclusion success. A re-run keeps its run_number and the list shows only its newest attempt.
// Action = ACTIONS[state][entry]; a release proceeds <=> action is reuse, or full-check and every full check passes.
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";
import { isMainModule } from "./main-module.mjs";

export const GATE_STATES = Object.freeze({
  green: "green",
  pending: "pending",
  notGreen: "not-green",
  noRun: "no-run",
  queryFailed: "query-failed",
});

const ACTIONS = Object.freeze({
  [GATE_STATES.green]: { "create-tag": "reuse", publish: "reuse" },
  [GATE_STATES.pending]: { "create-tag": "refuse", publish: "refuse" },
  [GATE_STATES.notGreen]: { "create-tag": "refuse", publish: "refuse" },
  [GATE_STATES.queryFailed]: { "create-tag": "refuse", publish: "refuse" },
  [GATE_STATES.noRun]: { "create-tag": "refuse", publish: "full-check" },
});

const RECOVERY = Object.freeze({
  [GATE_STATES.pending]:
    "Wait for the newest CI run of this commit to finish successfully, then re-run the failed jobs of this Release run.",
  [GATE_STATES.notGreen]:
    "Fix or re-run the newest CI run of this commit (the largest run number) until it succeeds, then re-run the failed jobs of this Release run. A fix that changes code needs a new version.",
  [GATE_STATES.queryFailed]: "Try again later: re-run the failed jobs of this Release run.",
  [GATE_STATES.noRun]:
    "Wait for CI on main to run this commit successfully, then re-run the failed jobs of this Release run; or push the tag yourself, which runs the full checks.",
});

/**
 * @param {string} state one of GATE_STATES
 * @param {string} entry create-tag or publish
 * @returns {{ action: string, recovery: string }} recovery is empty unless the action is refuse
 */
export function releaseDecision(state, entry) {
  if (!Object.hasOwn(ACTIONS, state) || !Object.hasOwn(ACTIONS[state], entry)) {
    throw new Error(`No release action for state '${state}' at entry '${entry}'.`);
  }
  const action = ACTIONS[state][entry];
  return { action, recovery: action === "refuse" ? RECOVERY[state] : "" };
}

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

if (isMainModule(import.meta)) {
  const { state, runId } = selectCiRunFromText(readFileSync(0, "utf8"), {
    sha: process.env.SHA ?? "",
    repo: process.env.REPO ?? "",
  });
  const entry = process.argv[2] ?? "";
  const { action, recovery } = releaseDecision(state, entry);
  if (action === "refuse") {
    console.error(`Refusing ${entry}: the newest CI push run on main for this commit gives ${state}. ${recovery}`);
  }
  console.log(`${state} ${runId ?? "-"} ${action}`);
}
