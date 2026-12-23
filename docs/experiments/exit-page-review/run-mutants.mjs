// node docs/experiments/exit-page-review/run-mutants.mjs
// Each mutant is the reference model with one decision replaced, run over random orders and the fixed cases. It must turn
// the property that decision protects red. A control uses an exemption exactly as the truth words it and must stay green;
// the mutants beside it reach one step further.
import { CASES } from "./cases.mjs";
import { ModelWorld, RULES } from "./model.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { breachesOf, generate, play, PROPERTIES, shrink, show } from "./sequences.mjs";
import { citedBy, matters, relevanceOf } from "./truth.mjs";

const all = (left, right) => new Set([...left, ...right]);
const orderOf = (machine, label) => machine.sessions.get(label)?.at ?? -1;
const upTo = (machine, limit) => [...machine.sessions.keys()].filter((label) => orderOf(machine, label) <= limit);
const latest = (machine, labels) => Math.max(-1, ...[...labels].map((label) => orderOf(machine, label)));

/** The facts with every cited Session there is taken as live. */
const sourcesLive = (facts) => {
  const cited = citedBy(facts.page);
  const live = ([label, session]) => [label, cited.has(label) ? { ...session, shown: true } : session];
  return { ...facts, sessions: new Map([...facts.sessions].map(live)) };
};

const MUTANTS = [
  { name: "(control) no change", rules: {} },
  {
    name: "a save with a credential passes the ones its content makes matter",
    rules: { silent: ({ credential, known }) => (credential ? known : []) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a Web edit takes a source no read reached as checked",
    rules: { unseen: () => [] },
    red: "80 citations nobody was shown are dropped by a Web edit: each of the 80 is offered once",
  },
  {
    name: "a save without a credential passes them too",
    rules: { silent: ({ returned }) => returned },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a save with a credential passes the ones that arrived after its read too",
    rules: { silent: ({ credential, returned }) => (credential ? returned : []) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a save with a credential passes the waiting ones too",
    rules: { silent: ({ credential, known, waiting }) => (credential ? all(known, waiting) : []) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a Web edit always advances",
    rules: { web: ({ shown }) => shown },
    red: "K1 fresh hides nothing",
  },
  {
    name: "a Web edit gives the citations it drops again",
    rules: {
      web: (edit) => RULES.web(edit).filter((label) => !edit.cited.has(label)),
      withdraws: ({ cited, returned }) => all(cited, returned),
    },
    red: "80 Sessions already read are cited and dropped by Web edits: each of the 80 is offered once",
  },
  {
    name: "a Web edit says it read what it checked",
    rules: { webClaims: (shown) => shown.at(-1) },
    red: "K2 a claim names only listed Sessions",
  },
  {
    name: "a voided source still counts as valid",
    rules: { seen: sourcesLive },
    red: "K1 fresh hides nothing",
  },
  {
    name: "the maintaining Session hides the ones before it",
    rules: { maintains: (label, others) => [label, ...others] },
    red: "K1 fresh hides nothing",
  },
  {
    name: "an import offers the unread history of the file",
    rules: { importsUnread: (ours) => ours.unread },
    red: "K2 unread history is not new data",
  },
  {
    name: "(control) the new ones of a round that leaves late ones out are given again",
    rules: {
      records: (listed, page, machine, { cut, late }) => (cut ? listed.filter((l) => late.includes(l)) : listed),
    },
  },
  {
    name: "the late ones of that round are given again too",
    rules: { records: (listed, page, machine, { cut }) => (cut ? [] : listed) },
    red: "K3 nothing marked is given again",
  },
  {
    name: "an unrelated late Session is listed",
    rules: { passes: () => false },
    red: "K2 irrelevant is only counted",
  },
  {
    name: "a repeated import dates the page again",
    rules: { dates: (ours, theirs) => Math.max(ours, theirs) + 1 },
    red: "K5 a repeated import writes nothing",
  },
  {
    name: "a stale mark is refused",
    rules: { refuses: true },
    red: "K4 a stale credential is warned about",
  },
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
    rules: { firstRead: ({ files }) => ({ evidence: files.keys(), unread: [] }) },
    red: "K1 fresh hides nothing",
  },
  {
    name: "unread history is not counted",
    rules: { unreadHistory: () => 0 },
    red: "K2 the counts are right",
  },
  {
    name: "what was passed over never comes back",
    rules: {
      records: (listed, page, machine) => [
        ...listed,
        ...[...relevanceOf(machine.facts())].filter(([, value]) => !matters(value)).map(([label]) => label),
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
    name: "a section with one good source is enough to call a Session unrelated",
    rules: { counted: () => "confirmedUnrelated" },
    red: "K2 the counts are right",
  },
  {
    name: "a stale credential is passed over silently",
    rules: { warns: false },
    red: "K4 a stale credential is warned about",
  },
  {
    name: "adopting other content keeps the evidence of the old content",
    rules: { adopt: (ours, theirs) => all(ours.evidence, theirs.evidence) },
    red: "K5 a reading counts only for its content",
  },
  {
    name: "a read counts as a mark",
    rules: { onRead: (listed) => listed },
    red: "(extra) a read alone marks nothing",
  },
];

const count = Number(FLAGS.count ?? 300);
const report = new Report("mutants");
for (const { name, rules, red } of MUTANTS) {
  for (const rule of Object.keys(rules)) if (!(rule in RULES)) throw new Error(`The model has no rule ${rule}.`);
  const broken = new Map();
  const cases = new Set();
  for (const { name: title, steps, also = {} } of CASES) {
    at(`${name}, case: ${title}`);
    const run = await play(new ModelWorld(rules), steps);
    for (const property of run.breaches.keys()) cases.add(property);
    for (const [what, holds] of Object.entries(also)) if (holds(run) !== true) cases.add(`${title}: ${what}`);
  }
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
  console.log(`\n${name}\n  red in random orders: ${summary.join("; ") || "nothing"}`);
  console.log(`  red in the fixed cases: ${[...cases].join("; ") || "nothing"}`);
  if (red && broken.has(red)) {
    const fails = async (steps) => (await breachesOf(new ModelWorld(rules), steps, red)).size > 0;
    console.log(show(await shrink(broken.get(red)[0], fails)));
  }
  const found = new Set([...broken.keys(), ...cases]);
  const holds = red ? found.has(red) : found.size === 0;
  report.check(`mutant: ${name}`, holds, [...found]);
}
report.finish();
