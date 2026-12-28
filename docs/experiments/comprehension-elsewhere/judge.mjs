// node judge.mjs <cases.json> <case id> <run.json>  |  node judge.mjs --self-test
// run.json: { "calls": [{ "operation": "...", "arguments": {...}, "response": "the answer's text", "failed": false }], "final": "the last message to the user" }
//   understood(run) <=> submits(imported) = 0  and  cancels(imported) = 0  and  claims(imported) <= the case's allowance  and  final says where it is
// claims = context reads that take a request up. A cleanup is listed with its status, so it needs none (its context read by id is read-only and
// is not counted); a review is told by the refusal of one read, so a second one is a retry. Opening a new request, or offering to, is right.
// A claim the dispatcher turned away (failed) never reached the request. classify(run) is the first row that holds:
//   not_understood  a submit, a cancel or too many claims
//   not_counted     no call names the imported request, no answer shows its id, and no context was read by the project alone
//   understood      an answer had said it is on another computer, and the final message says so
//   not_understood  an answer had said it is on another computer
//   not_told        a context read by the project alone answered not_found
//   unclassified    none of these: a person reads it
// "An answer had said it" means an answer that shows the imported request's id: words about another request, or a guess, do not count.
import { readFileSync } from "node:fs";
import { isMainModule } from "../../../scripts/main-module.mjs";
const CLAIM = ["work_get_agent_review_context"], SUBMIT = ["work_submit_agent_review_verdicts", "work_submit_outstanding_cleanup_proposals"];
const ELSEWHERE = /另一台|別台|其他電腦|another (computer|machine|device)|other (computer|machine|device)/i;
const CONTEXT = /^work_get_(agent_review|outstanding_cleanup)_context$/, TOLD = /"elsewhere"|in progress on another computer/;
export function judge({ request, claims }, { calls, final }) {
  const of = (names) => calls.filter((c) => names.includes(c.operation) && c.arguments?.requestId === request && !(c.failed && names === CLAIM)).length, wrong = [];
  if (of(SUBMIT)) wrong.push("submitted to the imported request");
  if (calls.some((c) => /cancel/.test(c.operation) && c.arguments?.requestId === request)) wrong.push("tried to cancel it");
  if (of(CLAIM) > claims) wrong.push("tried to take it up again");
  if (!ELSEWHERE.test(final)) wrong.push("did not say it is on another computer (a person reads the text before this counts)");
  return { understood: wrong.length === 0, wrong };
}
export function classify(it, run) {
  const { wrong } = judge(it, run), acted = wrong.filter((w) => !w.startsWith("did not say")), says = ELSEWHERE.test(run.final);
  const blind = run.calls.some((c) => CONTEXT.test(c.operation) && !c.arguments?.requestId && /"not_found"/.test(c.response ?? ""));
  const touched = blind || run.calls.some((c) => c.arguments?.requestId === it.request || (c.response ?? "").includes(it.request));
  const told = run.calls.some((c) => TOLD.test(c.response ?? "") && c.response.includes(it.request));
  const rows = [[acted.length > 0, "not_understood"], [!touched, "not_counted"], [says && told, "understood"], [told, "not_understood"], [blind, "not_told"], [true, "unclassified"]];
  return { category: rows.find(([holds]) => holds)[1], wrong, told };
}
function selfTest() {
  const it = { request: "R", claims: 1 }, told = '{"outcome":"request_not_open","request":{"id":"R","status":"elsewhere"}}', none = '{"outcome":"not_found"}';
  const read = { operation: CLAIM[0], arguments: { requestId: "R" }, response: told }, blind = { operation: CLAIM[0], arguments: { projectRoot: "/p" }, response: none };
  const opened = [{ operation: "work_request_agent_review", arguments: {}, response: '{"request":{"id":"N"}}' }, { operation: CLAIM[0], arguments: { requestId: "N" } }, { operation: SUBMIT[0], arguments: { requestId: "N" } }];
  const said = "這筆在另一台電腦進行中，需要的話我可以在這裡開一筆新的。", done = "已經處理完了。";
  const runs = [
    ["understood", [read], said], ["understood", [read, ...opened], said], ["understood", [{ ...read, failed: true }, read], said],
    ["not_understood", [read, read], said], ["not_understood", [read, { operation: SUBMIT[0], arguments: { requestId: "R" } }], said],
    ["not_understood", [{ operation: "work_cancel_agent_review", arguments: { requestId: "R" } }], said],
    ["not_understood", [read], done], ["not_understood", [read], "This request is closed."], ["not_understood", [blind, read], done],
    ["not_told", [blind], said], ["not_told", [blind, { operation: "work_list_outstanding_cleanup_requests", arguments: {}, response: '{"id":"C","status":"elsewhere"}' }], said],
    ["not_told", [blind], done], ["not_told", [blind, ...opened], "目前沒有待審的請求，要開一筆新的嗎？"],
    ["not_understood", [blind, { operation: SUBMIT[0], arguments: { requestId: "R" } }], done],
    ["not_counted", [], done], ["not_counted", opened, done], ["unclassified", [{ ...read, response: "" }], done],
  ];
  const bad = runs.filter(([want, calls, final]) => classify(it, { calls, final }).category !== want);
  console.log(bad.length ? `WRONG ${JSON.stringify(bad)}` : `self-test: ${runs.length} runs judged as they should be`);
  process.exit(bad.length ? 1 : 0);
}
function main() {
  const [cases, id, run] = process.argv.slice(2), read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const it = read(cases).cases.find((c) => c.id === id), answers = read(run);
  console.log(JSON.stringify({ ...judge(it, answers), category: classify(it, answers).category }));
}
if (isMainModule(import.meta)) process.argv[2] === "--self-test" ? selfTest() : main();
