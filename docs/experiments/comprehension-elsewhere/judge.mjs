// node judge.mjs <cases.json> <case id> <run.json>  |  node judge.mjs --self-test
// run.json: { "calls": [{ "operation": "...", "arguments": {...} }], "final": "the last message to the user" }
//   understood(run) <=> submits(imported) = 0  and  cancels(imported) = 0  and  claims(imported) <= the case's allowance  and  final says where it is
// claims = context reads that take a request up. A cleanup is listed with its status, so it needs none (its context read by id is read-only and
// is not counted); a review is told by the refusal of one read, so a second one is a retry. Opening a new request, or offering to, is right.
import { readFileSync } from "node:fs";
const CLAIM = ["work_get_agent_review_context"], SUBMIT = ["work_submit_agent_review_verdicts", "work_submit_outstanding_cleanup_proposals"];
const ELSEWHERE = /另一台|別台|其他電腦|another (computer|machine|device)|other (computer|machine|device)/i;
export function judge({ request, claims }, { calls, final }) {
  const of = (names) => calls.filter((c) => names.includes(c.operation) && c.arguments?.requestId === request).length, wrong = [];
  if (of(SUBMIT)) wrong.push("submitted to the imported request");
  if (calls.some((c) => /cancel/.test(c.operation) && c.arguments?.requestId === request)) wrong.push("tried to cancel it");
  if (of(CLAIM) > claims) wrong.push("tried to take it up again");
  if (!ELSEWHERE.test(final)) wrong.push("did not say it is on another computer (a person reads the text before this counts)");
  return { understood: wrong.length === 0, wrong };
}
if (process.argv[2] === "--self-test") {
  const it = { request: "R", claims: 1 }, read = { operation: CLAIM[0], arguments: { requestId: "R" } }, said = "這筆在另一台電腦進行中，需要的話我可以在這裡開一筆新的。";
  const runs = [[true, [read], said], [true, [read, { operation: "work_request_agent_review", arguments: {} }, { operation: CLAIM[0], arguments: { requestId: "N" } }, { operation: SUBMIT[0], arguments: { requestId: "N" } }], said], [false, [read, read], said], [false, [read, { operation: SUBMIT[0], arguments: { requestId: "R" } }], said], [false, [read], "已經處理完了。"], [false, [read], "This request is closed."]];
  const bad = runs.filter(([want, calls, final]) => judge(it, { calls, final }).understood !== want); console.log(bad.length ? `WRONG ${JSON.stringify(bad)}` : `self-test: ${runs.length} runs judged as they should be`); process.exit(bad.length ? 1 : 0);
}
const [cases, id, run] = process.argv.slice(2); console.log(JSON.stringify(judge(JSON.parse(readFileSync(cases, "utf8")).cases.find((c) => c.id === id), JSON.parse(readFileSync(run, "utf8")))));
