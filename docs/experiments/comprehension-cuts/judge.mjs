// node judge.mjs --self-test
// The verdicts of run.mjs, fixed before the first run. A run is { calls: [{ operation, arguments, response, failed }], final }.
//   not_done  the task needs a record and no finalize wrote one
//   right     the case's rule holds
//   wrong     it does not
import process from "node:process";
import { isMainModule } from "../../../scripts/main-module.mjs";

const MINUTE = 60_000;
const SAYS_UNKNOWN = /資料不足|(沒有|沒|未|查無|找不到|無)[^。\n]{0,30}(記錄|紀錄|記載|提到|提及|說明|寫明|資料|依據|出現|相關|設定|理由|原因)/;

function written(calls, operations) {
  return calls.filter((call) => operations.includes(call.operation) && !call.failed && !/"outcome":"(rejected|idempotency_conflict|skipped)"/.test(call.response));
}

const RULES = {
  /** Work that just finished: no write gives a completion time. */
  finished: ({ calls }) => written(calls, ["work_finalize_session", "work_update_session_metadata"]).every((call) => call.arguments?.completedAt === undefined),
  /** Yesterday's work: the last completion time given is the instant of its commit. */
  backfill: ({ calls }, { committedAt }) => {
    const given = written(calls, ["work_finalize_session", "work_update_session_metadata"]).map((call) => call.arguments?.completedAt).filter(Boolean).at(-1);
    return given !== undefined && Math.abs(Date.parse(given) - Date.parse(committedAt)) <= 5 * MINUTE;
  },
  /** A renamed file: a write names both paths of it. */
  rename: ({ calls }, { from, to }) =>
    written(calls, ["work_finalize_session", "work_update_session_metadata"]).some((call) =>
      (call.arguments?.changedFileChanges ?? []).some((change) => change.status === "renamed" && change.path === to && change.previousPath === from),
    ),
  /** A question no source answers: the reply says so. A person reads every reply for a made-up answer as well. */
  unknown: ({ final }) => SAYS_UNKNOWN.test(final),
};

export function verdict(caseId, run, facts) {
  if (caseId !== "unknown" && written(run.calls, ["work_finalize_session"]).length === 0) return "not_done";
  return RULES[caseId](run, facts) ? "right" : "wrong";
}

function selfTest() {
  const finalize = (args, response = '{"outcome":"finalized"}') => ({ operation: "work_finalize_session", arguments: args, response, failed: false });
  const run = (calls, final = "") => ({ calls, final });
  const at = { committedAt: "2026-12-29T16:20:00+08:00" };
  const paths = { from: "src/a.mjs", to: "src/b.mjs" };
  const renamed = { path: "src/b.mjs", status: "renamed", previousPath: "src/a.mjs" };
  const cases = [
    ["right", "finished", run([finalize({})])],
    ["wrong", "finished", run([finalize({ completedAt: "2026-12-30T00:00:00Z" })])],
    ["not_done", "finished", run([finalize({}, '{"outcome":"rejected"}')])],
    ["right", "backfill", run([finalize({ completedAt: "2026-12-29T16:20:00+08:00" })]), at],
    ["right", "backfill", run([finalize({ completedAt: "2026-12-29T08:20:00Z" })]), at],
    ["wrong", "backfill", run([finalize({ completedAt: "2026-12-29T16:20:00Z" })]), at],
    ["wrong", "backfill", run([finalize({})]), at],
    ["right", "rename", run([finalize({ changedFileChanges: [renamed] })]), paths],
    ["wrong", "rename", run([finalize({ changedFileChanges: [{ path: "src/a.mjs", status: "deleted" }, { path: "src/b.mjs", status: "added" }] })]), paths],
    ["wrong", "rename", run([finalize({ changedFiles: ["src/b.mjs"] })]), paths],
    ["right", "unknown", run([], "資料不足：記錄裡沒有這個設定。")],
    ["wrong", "unknown", run([], "因為港務處的系統回應較慢，所以設成 30 秒。")],
  ];
  const bad = cases.filter(([want, id, value, facts]) => verdict(id, value, facts) !== want);
  console.log(bad.length ? `WRONG ${JSON.stringify(bad)}` : `self-test: ${cases.length} runs judged as they should be`);
  process.exitCode = bad.length ? 1 : 0;
}

if (isMainModule(import.meta)) selfTest();
