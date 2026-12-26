// 1.4: with every `seen` empty, the new formula against the time rule as it was, over every small set of reports. What the
// first recompute changes against the columns the product stored: `../p40-reconfirm/run-upgrade.mjs`, loaded with
// `--import ./settle.mjs`.
//   node run-nulls.mjs
import "./settle.mjs";

const past = await import("../p40-reconfirm/formula.mjs?before");
const now = await import("../p40-reconfirm/formula.mjs");
const TIMES = ["1", "2", "3"];
const KINDS = [[], ["applied"], ["contradicted"], ["applied", "contradicted"]];
const each = (session) => KINDS.flatMap((kinds) => (kinds.length ? TIMES : ["1"]).map((at) => kinds.map((kind) => ({ id: session + kind, session, kind, at, seen: null }))));
const confirms = [[], ...TIMES.map((at) => [{ id: `c${at}`, session: null, kind: "manual_confirm", at, seen: null }]), TIMES.map((at) => ({ id: `d${at}`, session: null, kind: "manual_confirm", at, seen: null }))];
let sets = 0;
let apart = 0;
let asks = 0;
for (const a of each("a")) for (const b of each("b")) for (const c of each("c")) for (const d of confirms) {
  const reports = [...a, ...b, ...c, ...d];
  const [x, y] = [past.derive(reports), now.derive(reports)];
  sets += 1;
  if (y.review) asks += 1;
  if (JSON.stringify(x) !== JSON.stringify(y)) apart += 1;
}
console.log(`${sets} sets of reports, every list empty: ${apart} answers differ; ${asks} ask`);
process.exitCode = apart ? 1 : 0;
