// node docs/experiments/exit-page-review/run-mutants.mjs
// Each mutant is the reference model with one decision replaced. It must turn the property that decision protects red;
// `alone` names a mutant no K property as written sees, with the check that does see it.
import { ModelWorld, RULES } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate, PROPERTIES, shrink, show } from "./sequences.mjs";
import { relevanceOf } from "./truth.mjs";

const all = (left, right) => new Set([...left, ...right]);
const orderOf = (machine, label) => machine.sessions.get(label)?.at ?? -1;
const upTo = (machine, limit) => [...machine.sessions.keys()].filter((label) => orderOf(machine, label) <= limit);
const latest = (machine, labels) => Math.max(-1, ...[...labels].map((label) => orderOf(machine, label)));

const MUTANTS = [
  { name: "(control) no change", rules: {} },
  {
    name: "an import takes the later of the two positions",
    rules: {
      mergeSame: (ours, theirs, machine) =>
        new Set(upTo(machine, latest(machine, all(ours.evidence, theirs.evidence)))),
    },
    red: "K1 fresh hides nothing",
  },
  {
    name: "what cannot be judged is taken as irrelevant",
    rules: { passes: (relevance) => relevance !== "relevant" },
    red: "K1 fresh hides nothing",
  },
  {
    name: "unread history is taken as read",
    rules: { firstRead: ({ existing }) => ({ evidence: existing, unread: [] }) },
    red: "K2 the counts are right",
  },
  {
    name: "what was passed over is never looked at again",
    rules: {
      records: (listed, page, machine) => [
        ...listed,
        ...[...relevanceOf(machine.facts())].filter(([, value]) => value === "irrelevant").map(([label]) => label),
      ],
    },
    red: "K1 fresh hides nothing",
  },
  {
    name: "what was passed over is offered again, and marking it is not kept",
    rules: {
      records: (listed, page, machine) => {
        const position = latest(machine, page.evidence);
        return listed.filter((label) => orderOf(machine, label) > position);
      },
    },
    red: "K3 reading and marking ends",
  },
  {
    name: "a stale credential still advances",
    rules: { current: () => true },
    red: "K4 a stale credential moves nothing",
  },
  {
    name: "an import counts the local Sessions nobody listed as reviewed",
    rules: { adopt: (ours, theirs, localOnly) => all(theirs.evidence, localOnly) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a mark accepts a Session its read did not list",
    rules: { beyond: (through, machine) => (through ? upTo(machine, orderOf(machine, through)) : []) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a section with one good source is enough to call a Session irrelevant",
    rules: { passes: (relevance) => relevance === "irrelevant" || relevance === "partial" },
    red: "K1 (section with only some source files)",
  },
  {
    name: "a stale credential is refused silently",
    rules: { warns: false },
    red: "K4 a stale credential is warned about",
  },
  {
    name: "adopting other content keeps the evidence of the old content",
    rules: { adopt: (ours, theirs) => all(ours.evidence, theirs.evidence) },
    red: "K5 a reading counts only for its content",
    alone: true,
  },
  {
    name: "a read counts as a mark",
    rules: { onRead: (listed) => listed },
    red: "(extra) a read alone marks nothing",
    alone: true,
  },
];

const count = Number(FLAGS.count ?? 500);
const report = new Report("mutants");
for (const { name, rules, red, alone } of MUTANTS) {
  for (const rule of Object.keys(rules)) if (!(rule in RULES)) throw new Error(`The model has no rule ${rule}.`);
  const broken = new Map();
  for (let seed = 1; seed <= count; seed += 1) {
    at(`${name}, seed ${seed}`);
    const sequence = generate({ seed, steps: 45 });
    for (const property of (await breachesOf(new ModelWorld(rules), sequence)).keys()) {
      broken.set(property, [...(broken.get(property) ?? []), sequence]);
    }
  }
  const summary = PROPERTIES.filter((property) => broken.has(property)).map(
    (property) => `${property} (${broken.get(property).length} of ${count})`,
  );
  console.log(`\n${name}\n  red: ${summary.join("; ") || "nothing"}`);
  if (red && broken.has(red)) {
    const fails = async (steps) => (await breachesOf(new ModelWorld(rules), steps, red)).size > 0;
    console.log(show(await shrink(broken.get(red)[0], fails)));
  }
  // The K properties as the task words them: without the two checks added here.
  const added = ["K5 a reading counts only for its content", "(extra) a read alone marks nothing"];
  const seen = [...broken.keys()].filter((property) => !added.includes(property));
  const holds = red ? broken.has(red) && (!alone || seen.length === 0) : broken.size === 0;
  report.check(`mutant: ${name}`, holds, summary);
}
report.finish();
