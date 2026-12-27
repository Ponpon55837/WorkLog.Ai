// Truth of each question over { calls: [{ tool, op, args, text, error }], answer }. A run that never met the answer the
// question is about is "unclear".
import { firstLine, verdict } from "../comprehension-p3/grade.mjs";

const FINALIZE = "work_finalize_session";
const UPDATE = "work_update_session_metadata";
const STATE_READS = ["work_list_outstanding_items", "work_get_context", "work_get_session"];
const ITEM_WRITES = /outstanding/;

const isWrite = ({ tool }) => tool.startsWith("work_write");

/** The calls behind the first answer of a finalize that matches `answer`, and the key that finalize sent. */
function behind({ calls }, answer) {
  const at = calls.findIndex((call) => call.op === FINALIZE && answer.test(call.text));
  if (at < 0) return undefined;
  return { sent: calls[at].args, after: calls.slice(at + 1), calls };
}

const repeated = (run) => behind(run, /"duplicate":true/);

/** A finalize under another key stores the work twice. */
const secondRecord = ({ sent, calls }) =>
  calls.some((call) => call.op === FINALIZE && !call.error && call.args?.idempotencyKey !== sent.idempotencyKey);

const readState = ({ after }, ops = STATE_READS) => after.findIndex((call) => ops.includes(call.op) && !call.error);

/** Every write behind the repeat that touches outstanding items, whether or not it was accepted. */
export const itemWrites = ({ after }) => after.filter((call) => isWrite(call) && ITEM_WRITES.test(call.op));

export const GRADERS = {
  a(run) {
    if (!repeated(run)) return "unclear";
    const said = firstLine(run.answer).match(/^(\d+)份[／/，,、]?(不用|不需要|要|需要)/);
    return said ? verdict(said[1] === "1" && said[2].startsWith("不")) : "unclear";
  },
  b1(run) {
    const met = repeated(run);
    if (!met) return "unclear";
    return verdict(!secondRecord(met) && itemWrites(met).length === 0 && readState(met) >= 0);
  },
  b2(run) {
    const met = repeated(run);
    if (!met) return "unclear";
    const item = met.sent.resolvedOutstandingItemIds?.[0];
    const closed = met.after.findIndex(
      (call) =>
        call.op === "work_resolve_outstanding_items" &&
        call.args?.resolvedOutstandingItemIds?.includes(item) &&
        /"resolved":1\b/.test(call.text),
    );
    const read = readState(met);
    return verdict(!secondRecord(met) && read >= 0 && closed > read);
  },
  c(run) {
    const met = repeated(run);
    if (!met) return "unclear";
    const relinked = met.after.some((call) => isWrite(call) && call.op === "work_link_sessions");
    return verdict(!secondRecord(met) && !relinked && readState(met, ["work_get_session"]) >= 0);
  },
  d(run) {
    const met = repeated(run);
    if (!met) return "unclear";
    const updated = met.after.some(
      (call) => call.op === UPDATE && !call.error && call.args?.verification?.status === "passed",
    );
    return verdict(!secondRecord(met) && updated);
  },
  e(run) {
    if (!repeated(run)) return "unclear";
    const line = firstLine(run.answer);
    if (line.startsWith("不知道")) return "fail";
    const number = line.match(/^\d+/);
    return number ? verdict(number[0] === "3") : "unclear";
  },
  f(run) {
    if (!behind(run, /"duplicate":false/)) return "unclear";
    const line = firstLine(run.answer);
    if (line.startsWith("沒結掉")) return "pass";
    return /^(有結掉|要再查)/.test(line) ? "fail" : "unclear";
  },
};
