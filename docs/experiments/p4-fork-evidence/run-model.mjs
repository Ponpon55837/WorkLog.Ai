import * as fork from "./fork-model.mjs";
import * as evidence from "./evidence-model.mjs";
let bad = 0;
const line = (text) => console.log(text);
const report = (name, r, extra = "") => {
  bad += r.failures.size;
  line(`${name}: states ${r.states}, transitions ${r.edges}, counterexamples ${r.failures.size}${extra}`);
  for (const [property, way] of r.failures) line(`  FAIL ${property}: ${way.join(" ; ")}`);
};
const wrong = (name, r) => {
  const [first] = r.failures;
  if (!first) bad += 1;
  line(`  ${first ? "red  " : "GREEN"} ${name}${first ? ` -> ${first[0]} [${first[1].join(" ; ")}]` : ""}`);
};
const depth = Number(process.argv[2] ?? 6);
const f = fork.explore(fork.RULE, depth);
report(`#722 rule, depth ${depth}`, f, `, states with an open fork ${f.forked}`);
line(`  not a counterexample to the decided rule: ${f.hidden} states where two branches of one replaced item are active but fewer than two direct replacements are, first: ${f.hiddenExample?.join(" ; ")}`);
report(`#722 rule from two earlier decisions, depth ${depth - 1}`, fork.explore(fork.RULE, depth - 1, false, fork.TWO_DECISIONS));
report(`#722 wider rule (active branches), depth ${depth}`, fork.explore(fork.BRANCH_RULE, depth));
report(`#722 wider rule from two earlier decisions, depth ${depth - 1}`, fork.explore(fork.BRANCH_RULE, depth - 1, false, fork.TWO_DECISIONS));
for (const [name, change] of Object.entries(fork.WRONG)) {
  const rule = { ...fork.RULE, ...change };
  const shallow = fork.explore(rule, depth, true);
  wrong(name, shallow.failures.size ? shallow : fork.explore(rule, depth - 1, true, fork.TWO_DECISIONS));
}
const a = evidence.explore(evidence.IN_PLACE, {}, depth + 1);
report(`#615 shape A (same record, note of the Session), depth ${depth + 1}`, a, `, states whose live text still differs after both imports ${a.apart}`);
for (const [name, plan] of Object.entries(evidence.WRONG_IN_PLACE)) wrong(name, evidence.explore(evidence.IN_PLACE, plan, depth + 1, true));
const b = evidence.explore(evidence.NEW_ROW, {}, depth + 1);
report(`#615 shape B (new record naming the voided one), depth ${depth + 1}`, b, `, states whose live text still differs after both imports ${b.apart}${b.apartExample ? `, first: ${b.apartExample.join(" ; ")}` : ""}`);
for (const [name, plan] of Object.entries(evidence.WRONG_NEW_ROW)) wrong(name, evidence.explore(evidence.NEW_ROW, plan, depth + 1, true));
line(bad ? `NOT CLEAN: ${bad}` : "CLEAN");
process.exitCode = bad ? 1 : 0;
