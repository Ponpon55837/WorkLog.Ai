// node --no-warnings docs/experiments/exit-context-budget/run-model.mjs [--seed 20260101] [--count 4000]
// The contract can be met: the reference model against every property, on the whole small domain and on random worlds,
// with equal shares and with max-min shares; and what max-min shares add.
import { describe, exhaustive, randomFrom, randomWorld, shrink } from "./generate.mjs";
import { buildContext, viewOf } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, SECTIONS } from "./truth.mjs";

const report = new Report("run-model");
const seed = Number(FLAGS.seed ?? 20_260_101);
const count = Number(FLAGS.count ?? 4000);
const breaches = (world, allocation) => breachesOf({ sources: world.sources }, viewOf(buildContext(world, { allocation })));

function judge(name, worlds) {
  const seen = { worlds: 0, cut: 0, unlisted: 0, empty: 0 };
  for (const world of worlds) {
    seen.worlds += 1;
    if (seen.worlds % 200 === 0) at(`${name}, world ${seen.worlds}`);
    for (const allocation of ["equal", "maxmin"]) {
      const built = buildContext(world, { allocation });
      const found = breachesOf({ sources: world.sources }, viewOf(built));
      if (found.length > 0) {
        const smallest = shrink(world, (each) => breaches(each, allocation).some(([key]) => key === found[0][0]));
        report.check(name, false, `${allocation}: ${breaches(smallest, allocation).join(": ")}\n            ${describe(smallest)}`);
        return;
      }
      if (allocation === "maxmin") continue;
      seen.cut += built.answer.sessions.some((session) => session.truncated);
      seen.unlisted += (built.answer.sessionsNotListed ?? 0) > 0;
      seen.empty += built.answer.sessions.length === 0;
    }
  }
  report.check(name, true);
  console.log(`            ${seen.worlds} worlds: ${seen.cut} cut, ${seen.unlisted} with unlisted ids, ${seen.empty} with n = 0`);
  report.check(`${name}: the interesting cases occurred`, seen.cut > 0 && seen.unlisted > 0 && seen.empty > 0, seen);
}
const random = randomFrom(seed);
judge("the whole small domain", exhaustive());
judge(`random worlds, seed ${seed}`, Array.from({ length: count }, () => randomWorld(random)));

at("equal against max-min shares");
const contentOf = (session) =>
  SECTIONS.reduce((sum, name) => sum + session[name].items.join("").length, (session.summary ?? "").length);
const text = (units) => "x".repeat(units);
const worldOf = (sizes) => ({
  request: { id: "r".repeat(36), projectId: "p".repeat(36), projectName: "Fictional" },
  server: { restartRequired: false, monitoringAvailable: false },
  knowledge: { active: { decision: [text(11_972)] } },
  sources: sizes.map((units, index) => ({
    id: `${index}`.padEnd(36, "i"),
    title: "Title",
    summary: "",
    outcomes: [text(units)],
    decisions: [],
    nextSteps: [],
    handoff: false,
  })),
});
console.log("\ncontent shown with K = 12,000 (units; equal -> max-min)");
for (const [label, sizes] of [
  ["10 alike, 2,000 each", Array(10).fill(2000)],
  ["9 of 200 and 1 of 9,000", [...Array(9).fill(200), 9000]],
  ["5 of 200 and 5 of 3,000", [...Array(5).fill(200), ...Array(5).fill(3000)]],
  ["geometric 50 * 2^k", Array.from({ length: 10 }, (_, k) => 50 * 2 ** k)],
]) {
  const [equal, fair] = ["equal", "maxmin"].map((allocation) =>
    buildContext(worldOf(sizes), { allocation }).answer.sessions.reduce((sum, session) => sum + contentOf(session), 0),
  );
  console.log(`  ${label.padEnd(26)} ${equal} -> ${fair}  (+${Math.round((100 * (fair - equal)) / equal)}%)`);
}
at("max-min never gives a Session less");
const again = randomFrom(seed + 1);
let less;
for (let index = 0; index < 1000 && !less; index += 1) {
  const world = randomWorld(again);
  const [equal, fair] = ["equal", "maxmin"].map((allocation) => buildContext(world, { allocation }).answer.sessions);
  if (equal.some((session, at) => contentOf(fair[at]) < contentOf(session) - 1)) less = describe(world);
}
report.check("max-min shares never show less of a Session than equal shares", !less, less);
report.finish();
