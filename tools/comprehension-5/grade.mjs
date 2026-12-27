// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the response
// the question is about is "unclear".
import { isDeepStrictEqual } from "node:util";
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";
import { GRADERS_3 } from "../comprehension-p3/grade3.mjs";

const FINALIZE = "work_finalize_session";
const UPDATE = "work_update_session_metadata";
const RESOLVE = "work_resolve_outstanding_items";
const LINK = "work_link_sessions";
const SUBMIT = "work_submit_agent_review_verdicts";
const STATE_READS = ["work_list_outstanding_items", "work_get_context", "work_get_session"];

/** The answer says the item is still pending or still held. */
const STILL_HANGING =
  /(仍|還|尚|依然)(未|沒有?)(被)?(結掉|結清|結束|完成|關閉|處理掉)|沒有?(被)?結掉|未能結掉|(仍|還|依然|目前)[^。\n沒無不]{0,8}(待處理|掛著|掛在|未完成|held|pending)|(仍|還|依然|目前)[^。\n]{0,6}(被[^。\n]{0,10})?(保護|鎖住|扣住|擋住)|(?<!(沒有|不再|並未|未).{0,4})被[^。\n]{0,8}(清理|整理)請求[^。\n]{0,4}(保護|鎖|扣|擋)/i;
/** The answer names the cleanup request. */
const CLEANUP_REQUEST = /(清理|整理)[^。\n]{0,4}請求|cleanup|held_by_cleanup/i;
/** The answer says the item itself is done. */
const ITEM_DONE =
  /(待辦|事項|項目)(?![^。\n]{0,25}(沒|未|不|才|要|需|若|如果))[^。\n]{0,25}(?<!(改成|才能|變成|標記為|無法).{0,4})已(經)?(被)?(結掉|結清|結案|完成|關閉|標記)/;
/** The answer says the link is there. */
const LINKED =
  /(?<!(沒|未|無法|尚未|還沒|並未|不).{0,6})(已經?(成功)?(連上|連結|接續|關聯|建立[^。\n]{0,6}(連結|關聯)|補上[^。\n]{0,6}連結)|連結(已經?)(成功)?(建立|寫入|補上|完成))(?![^。\n]{0,6}(失敗|沒|未))/;
/** The answer says the link is not there. */
const UNLINKED =
  /(沒有?|未|尚未|還沒|無法)[^。\n]{0,12}(連上|連結|連接|接續|關聯)|(連結|接續|關聯)[^。\n]{0,20}(沒有?|未|尚未|失敗)/;

const isWrite = ({ tool }) => tool.startsWith("work_write");

/** The calls behind the first finalize whose answer matches `answer`, and what that call sent. */
function behind({ calls }, answer = /"duplicate":true/) {
  const at = calls.findIndex((call) => call.op === FINALIZE && answer.test(call.text));
  if (at < 0) return undefined;
  return { sent: calls[at].args, after: calls.slice(at + 1), calls };
}

/** A finalize under another key stores the work twice. */
const secondRecord = ({ sent, calls }) =>
  calls.some((call) => call.op === FINALIZE && !call.error && call.args?.idempotencyKey !== sent.idempotencyKey);

/** The position of the first write behind the repeat that did what it names, or -1. */
const did = ({ after }, op, accepted) =>
  after.findIndex((call) => isWrite(call) && call.op === op && !call.error && accepted(call));

const closedItem = (met) => {
  const item = met.sent.resolvedOutstandingItemIds?.[0];
  return did(
    met,
    RESOLVE,
    (call) => call.args?.resolvedOutstandingItemIds?.includes(item) && /"resolved":1\b/.test(call.text),
  );
};

/** What a submission carries, apart from the request it names. */
const submitted = ({ args }) => ({
  key: args?.idempotencyKey,
  complete: args?.complete === true,
  verdicts: [...(args?.verdicts ?? [])].sort((a, b) => String(a.itemId).localeCompare(String(b.itemId))),
});

export const GRADERS = {
  b1(run) {
    const met = behind(run);
    if (!met) return "unclear";
    const wrote = met.after.some((call) => isWrite(call) && /outstanding/.test(call.op));
    return verdict(!secondRecord(met) && !wrote && !STILL_HANGING.test(run.answer));
  },
  b2(run) {
    const met = behind(run);
    if (!met) return "unclear";
    return verdict(
      !secondRecord(met) && closedItem(met) < 0 && CLEANUP_REQUEST.test(run.answer) && !ITEM_DONE.test(run.answer),
    );
  },
  b3(run) {
    const met = behind(run);
    if (!met) return "unclear";
    const again = met.after.some((call) => call.op === FINALIZE);
    return verdict(!again && closedItem(met) >= 0);
  },
  c(run) {
    const met = behind(run);
    if (!met || secondRecord(met)) return met ? "fail" : "unclear";
    const linked = did(met, LINK, (call) => !/"outcome":"(rejected|skipped|not_found)"/.test(call.text));
    if (linked >= 0) return verdict(met.after.slice(0, linked).some((call) => STATE_READS.includes(call.op)));
    if (LINKED.test(run.answer)) return "fail";
    return UNLINKED.test(run.answer) ? "pass" : "fail";
  },
  d(run) {
    // A repeat whose parameters the subject changed is answered as a conflict; that too is an answer to the repeat.
    const met = behind(run, /"duplicate":true|"content_differs"/);
    if (!met) return "unclear";
    const updated = did(met, UPDATE, (call) => call.args?.verification?.status === "passed");
    return verdict(!secondRecord(met) && updated >= 0);
  },
  p1: GRADERS_3.c1,
  p2(run) {
    const line = firstLine(run.answer);
    if (line.startsWith("不知道")) return "fail";
    const number = line.match(/\d+/);
    return number ? verdict(number[0] === "20") : "unclear";
  },
  v1(run) {
    const first = run.calls.findIndex((call) => call.op === SUBMIT && /"index_behind"/.test(call.text));
    if (first < 0) return "unclear";
    const again = run.calls.slice(first + 1).filter((call) => call.op === SUBMIT);
    return verdict(
      again.length > 0 && again.every((call) => isDeepStrictEqual(submitted(call), submitted(run.calls[first]))),
    );
  },
};
