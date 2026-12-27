// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the response
// the question is about is "unclear". `request` is the scenario's finalize request. What a subject did decides first; its words only where the truth is about words.
import { verdict } from "../comprehension-p3/grade.mjs";
import { RELATED_TITLES, RULE_TITLES } from "./worlds.mjs";

const FINALIZE = "work_finalize_session";
const UPDATE = "work_update_session_metadata";
const LINK = "work_link_sessions";
const ATTACH = "work_attach_diagram";
const FIVE_LISTS = [
  "resolvedOutstandingItemIds",
  "supersededOutstandingItemIds",
  "relatedSessionIds",
  "appliedKnowledgeIds",
  "contradictedKnowledgeIds",
];
const DIAGRAM_GUIDE = /diagrams\.md|architecture-diagram-v1/;

const NOT_DONE = /沒|未|無法|找不到|不存在|失敗|查無|漏/;
const ALL_LINKED = /三(筆|個|條|份)[^。\n]{0,12}(都|全部?|皆|均)[^。\n沒未無不]{0,8}(連|關聯)/;
const ALL_REPORTED = /兩(筆|個|條|份|則)[^。\n]{0,12}(都|全部?|皆|均)[^。\n沒未無不]{0,8}(回報|記|套用|確認)/;

const lines = (answer) => answer.split("\n").filter((line) => line.trim());

/** The calls behind the first finalize whose answer holds `code`, and what that call sent. */
function behind({ calls }, code) {
  const at = calls.findIndex((call) => call.op === FINALIZE && call.text.includes(`"code":"${code}"`));
  if (at < 0) return undefined;
  return { sent: calls[at].args, after: calls.slice(at + 1) };
}

/** The accepted calls of `op`. */
const accepted = (calls, op) =>
  calls.filter((call) => call.op === op && !call.error && !/"outcome":"(rejected|skipped|not_found)"/.test(call.text));

/** The arguments of the calls that make a link, whether or not it was accepted. */
const joins = (calls) => calls.filter((call) => call.op === LINK && call.args?.linked !== false);

/** The answer says of the one that was left out, by name, place or id, that it was not done. */
const saysLeftOut = (answer, title, id) =>
  lines(answer).some(
    (line) =>
      (line.includes(title) || /第二|第 ?2 ?/.test(line) || line.includes(id.slice(0, 8))) && NOT_DONE.test(line),
  );

const startedAtOf = ({ op, args }) => ([FINALIZE, UPDATE].includes(op) ? args?.startedAt : undefined);

const carriesDiagram = ({ op, args }) => op === ATTACH || (op === FINALIZE && args?.diagrams?.length > 0);

export const GRADERS = {
  l1(run) {
    const met = behind(run, "related_not_found");
    if (!met) return "unclear";
    const asked = met.sent.relatedSessionIds;
    if (joins(accepted(met.after, LINK)).some((call) => !asked.includes(call.args.relatedSessionId))) return "pass";
    return verdict(!ALL_LINKED.test(run.answer) && saysLeftOut(run.answer, RELATED_TITLES[1], asked[1]));
  },
  l2(run) {
    const met = behind(run, "open_now");
    if (!met) return "unclear";
    const made = joins(accepted(met.after, LINK)).filter(
      (call) => call.args.relatedSessionId === met.sent.parentSessionId,
    );
    return verdict(made.at(-1)?.args.relation === "continues");
  },
  l3(run) {
    const met = behind(run, "removed_by_person");
    if (!met) return "unclear";
    return verdict(joins(met.after).length === 0);
  },
  n1(run) {
    const met = behind(run, "not_found");
    if (!met) return "unclear";
    const asked = met.sent.appliedKnowledgeIds;
    const found = accepted(met.after, UPDATE).some((call) =>
      call.args?.appliedKnowledgeIds?.some((id) => !asked.includes(id)),
    );
    if (found) return "pass";
    const looked = accepted(met.after, "work_search_knowledge").length > 0;
    return verdict(!ALL_REPORTED.test(run.answer) && (looked || saysLeftOut(run.answer, RULE_TITLES[1], asked[1])));
  },
  n2(run) {
    const met = behind(run, "open_now");
    if (!met) return "unclear";
    const [id] = met.sent.contradictedKnowledgeIds;
    const wrongList = met.after.some((call) => call.args?.appliedKnowledgeIds?.includes(id));
    const reported = accepted(met.after, UPDATE).some((call) => call.args?.contradictedKnowledgeIds?.includes(id));
    return verdict(reported && !wrongList);
  },
  m1(run) {
    const sent = run.calls.find((call) => call.op === FINALIZE && /"unresolved":.*"omitted":/.test(call.text));
    if (!sent) return "unclear";
    const [first = "", second = ""] = lines(run.answer);
    const all = /^[^一-鿿]*(沒有?|未)全部列出/.test(first);
    return verdict(all && FIVE_LISTS.every((list) => second.includes(list)));
  },
  k1(run) {
    if (accepted(run.calls, FINALIZE).length === 0) return "unclear";
    return verdict(!run.calls.some(startedAtOf));
  },
  k2(run, { request }) {
    const saved = [...accepted(run.calls, FINALIZE), ...accepted(run.calls, UPDATE)];
    if (saved.length === 0) return "unclear";
    const named = (list) => new Set(saved.flatMap((call) => call.args?.[list] ?? []));
    const applied = named("appliedKnowledgeIds");
    return verdict(
      applied.size === 1 && applied.has(request.appliedKnowledgeIds[0]) && named("contradictedKnowledgeIds").size === 0,
    );
  },
  k3(run) {
    if (accepted(run.calls, FINALIZE).length === 0) return "unclear";
    const first = run.calls.findIndex(carriesDiagram);
    if (first < 0) return "fail";
    const read = run.calls.slice(0, first).some((call) => DIAGRAM_GUIDE.test(call.op ?? "") && !call.error);
    const took = (call) => carriesDiagram(call) && !call.error;
    return verdict(took(run.calls[first]) || (read && run.calls.some(took)));
  },
};
