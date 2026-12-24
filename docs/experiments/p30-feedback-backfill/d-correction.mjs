// D. One Session reports the other kind (#623): three orders, both on one computer and one on each, and what the
// receipt says when it changes back. Every expectation is written by hand.
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { mock } from "node:test";
import { directory, productUrl, replicaUrl, ruleUrl } from "./replica.mjs";
import { same } from "./shapes.mjs";
import { check, Computer, finish, red, root, settle } from "./world.mjs";

const startedAt = performance.now();
const { WorkIntelligenceStore: Old } = await import(productUrl);
const { WorkIntelligenceStore: New } = await import(replicaUrl());
const { derivedOf } = await import(ruleUrl());
const AT = "2026-09-02T00:00:00.000Z";

/** Steps are "<computer> <what>"; `sync` imports both ways until nothing is written. */
const CASES = [
  {
    name: "applied, then contradicted",
    steps: ["a applied", "a contradicted"],
    want: "doubt S, 0 yes 1 no",
    says: "withdrawn",
  },
  {
    name: "contradicted, then applied",
    steps: ["a contradicted", "a applied"],
    want: "yes S, 1 yes 0 no",
    says: "withdrawn",
  },
  {
    name: "applied, contradicted, applied again",
    steps: ["a applied", "a contradicted", "a applied"],
    want: "doubt S, 0 yes 1 no",
    says: "cannot be changed back",
  },
  {
    name: "contradicted, applied, contradicted again",
    steps: ["a contradicted", "a applied", "a contradicted"],
    want: "yes S, 1 yes 0 no",
    says: "cannot be changed back",
  },
  {
    name: "after that a person confirms: the way out the receipt names",
    steps: ["a applied", "a contradicted", "a applied", "a person"],
    want: "yes person, 1 yes 1 no",
  },
  {
    name: "after that another Session reports: the other way out",
    steps: ["a applied", "a contradicted", "a applied", "a other applied"],
    want: "yes U, 1 yes 1 no",
  },
  { name: "both kinds in one call", steps: ["a both"], want: "doubt S, 0 yes 1 no", says: "kept as contradicted" },
  { name: "one kind on each computer", steps: ["a applied", "b contradicted", "sync"], want: "doubt S, 0 yes 0 no" },
  {
    name: "one kind on each, then the Session is voided",
    steps: ["a applied", "b contradicted", "sync", "a void"],
    want: "nothing, 0 yes 0 no",
  },
  {
    name: "one kind on each, then the Session reports once more",
    steps: ["a applied", "b contradicted", "sync", "a applied", "sync"],
    want: "yes S, 1 yes 0 no",
    says: "withdrawn",
  },
  {
    name: "one kind on each, then a person confirms",
    steps: ["a applied", "b contradicted", "sync", "a person"],
    want: "yes person doubt S, 1 yes 0 no",
    ruling: "the decided formula leaves it in doubt for good",
    variant: "yes person, 1 yes 0 no",
  },
  {
    name: "opposite corrections on the two computers",
    steps: ["a applied", "a contradicted", "b contradicted", "b applied", "sync"],
    want: "nothing, 0 yes 0 no",
    ruling: "each computer withdrew what the other kept: no kind is left and this Session cannot report again",
  },
];

function describe(db, { knowledge, s, u }) {
  const { at, session, review, confirmed, contradicted } = derivedOf(db, knowledge);
  const who = (id) => ({ [s]: "S", [u]: "U" })[id] ?? "person";
  const said = [at ? `yes ${who(session)}` : "", review ? `doubt ${who(review)}` : ""].filter(Boolean).join(" ");
  return `${said || "nothing"}, ${confirmed} yes ${contradicted} no`;
}

function play({ steps }) {
  const a = new Computer(New).track();
  const slot = { knowledge: a.knowledge(), s: a.session(AT), u: a.session("2026-09-03T00:00:00.000Z") };
  const b = new Computer(New);
  b.import(a.export());
  const computers = { a, b };
  let receipt;
  let unwritten = true;
  for (const step of steps) {
    if (step === "sync") {
      settle(a, b);
      continue;
    }
    const [who, ...what] = step.split(" ");
    const computer = computers[who];
    const before = JSON.stringify([
      computer.rows(slot.knowledge),
      computer.db.prepare("SELECT * FROM knowledge_audit ORDER BY id").all(),
    ]);
    const kind = what.at(-1);
    if (kind === "person") computer.confirm(slot.knowledge);
    else if (kind === "void") computer.void(slot.s);
    else if (kind === "both") {
      const ids = [slot.knowledge];
      receipt = computer.store.updateSessionMetadata({
        sessionId: slot.s,
        appliedKnowledgeIds: ids,
        contradictedKnowledgeIds: ids,
      });
    } else receipt = computer.report(what[0] === "other" ? slot.u : slot.s, kind, slot.knowledge);
    unwritten =
      before ===
      JSON.stringify([
        computer.rows(slot.knowledge),
        computer.db.prepare("SELECT * FROM knowledge_audit ORDER BY id").all(),
      ]);
  }
  const history = a.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: slot.knowledge });
  const result = {
    said: describe(a.db, slot),
    other: steps.includes("sync") && steps.at(-1) === "sync" ? describe(b.db, slot) : undefined,
    warnings: receipt?.knowledgeWarnings ?? [],
    counts: receipt?.knowledgeFeedback,
    unwritten,
    rows: a.rows(slot.knowledge).length,
    listed: history.feedback?.items?.length ?? JSON.stringify(history).slice(0, 200),
  };
  a.close();
  b.close();
  return result;
}

function verify(print) {
  const broken = [];
  for (const entry of CASES) {
    const got = play(entry);
    const wrong = [];
    if (got.said !== entry.want) wrong.push(`${got.said}, not ${entry.want}`);
    if (got.other !== undefined && got.other !== entry.want) wrong.push(`the other computer says ${got.other}`);
    if (entry.says && !got.warnings.some((text) => text.includes(entry.says))) wrong.push(`the receipt is silent`);
    if (entry.says?.startsWith("cannot") && !(got.unwritten && got.counts.applied + got.counts.contradicted === 0))
      wrong.push("a refused report was written or counted");
    broken.push(...wrong.map((text) => `${entry.name}: ${text}`));
    if (got.listed !== got.rows) wrong.push(`the history lists ${got.listed} of ${got.rows} rows`);
    if (print) {
      console.log(
        `| ${entry.name} | ${got.said} | ${got.rows}/${got.listed} | ${got.warnings.map((text) => text.replace(/^\S+ /, "")).join(" ") || "-"} | ${entry.ruling ?? ""} |`,
      );
    }
  }
  return broken;
}

console.log("| case | answer | rows kept/listed | the last receipt says | to rule on |\n|---|---|---|---|---|");
const broken = verify(true);
check(`${CASES.length} cases`, broken.length === 0);
for (const text of broken) console.log(`     ${text}`);

globalThis.p30Variant = "later confirmation settles";
for (const entry of CASES) {
  const { said } = play(entry);
  const want = entry.variant ?? entry.want;
  if (entry.variant || said !== want)
    check(`variant "a later confirmation settles a conflict", ${entry.name}`, said === want, said);
}
globalThis.p30Variant = undefined;

for (const mutant of ["both stay live", "silent third report", "no conflict rule"]) {
  globalThis.p30Mutant = mutant;
  red(mutant, verify());
}
globalThis.p30Mutant = undefined;

// Two edges of two computers.
{
  // A permanent deletion writes a backup first, so this one is a file.
  const a = new Computer(New, join(directory, "deleting.db")).track();
  const [knowledge, s] = [a.knowledge(), a.session(AT)];
  const b = new Computer(New);
  b.import(a.export());
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 1_000 });
  const times = [a.confirm(knowledge), b.confirm(knowledge), a.confirm(knowledge)];
  mock.timers.reset();
  const rounds = settle(a, b);
  const counts = [a, b].map(({ db }) => derivedOf(db, knowledge).confirmed);
  check(
    "one clock value: two people are one report, one person twice is two",
    times[0] === times[1] && times[2] > times[0] && rounds !== undefined && same(counts, [2, 2]),
    `counted ${counts.join("/")}`,
  );
  // Deleted for good on one computer while the other reports from it: a deletion is not carried by a file.
  a.remove(s);
  b.report(s, "contradicted", knowledge);
  const again = settle(a, b);
  const [here, there] = [a, b].map(({ db }) => derivedOf(db, knowledge));
  const dangling = a.db.prepare("PRAGMA foreign_key_check").all().length;
  check(
    "a report of a Session deleted here is refused here and stays there",
    again !== undefined && dangling === 0 && here.contradicted === 0 && there.contradicted === 1,
    `contradicted ${here.contradicted}/${there.contradicted}`,
  );
}

// What today's product answers, and two texts and stamps that other code reads.
const old = new Computer(Old).track();
const columns = (id) => old.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id);
for (const kinds of [
  ["applied", "contradicted"],
  ["contradicted", "applied"],
  ["applied", "contradicted", "applied"],
]) {
  const [knowledge, s] = [old.knowledge(), old.session(AT)];
  const receipts = kinds.map((kind) => old.report(s, kind, knowledge));
  const row = columns(knowledge);
  console.log(
    `     today, ${kinds.join(" then ")}: confirmed ${row.last_confirmed_at ? "yes" : "no"}, doubt ${row.review_json ? "yes" : "no"}, ${old.rows(knowledge).length} live rows, receipt ${JSON.stringify(receipts.at(-1).knowledgeWarnings ?? "silent")}`,
  );
}
const next = new Computer(New).track();
const texts = [old, next].map((computer) => {
  const [knowledge, s] = [computer.knowledge(), computer.session(AT)];
  const stamp = () => computer.db.prepare("SELECT change_seq, updated_at FROM knowledge WHERE id = ?").get(knowledge);
  const before = stamp();
  computer.report(s, "contradicted", knowledge);
  const after = stamp();
  const read =
    computer === old
      ? columns(knowledge).review_json
      : JSON.stringify(
          computer.store.searchKnowledge({ projectId: computer.projectId }).items.find(({ id }) => id === knowledge)
            .review,
        );
  return {
    text: read.replace(s, "S"),
    stamped: before.change_seq !== after.change_seq,
    updated: before.updated_at !== after.updated_at,
  };
});
check(
  "the derived doubt has the stored text, which a review request's fingerprint hashes",
  same(texts[0].text, texts[1].text),
  texts[1].text,
);
console.log(
  `     a report moves knowledge.change_seq: today ${texts[0].stamped}, prototype ${texts[1].stamped}; updated_at: today ${texts[0].updated}, prototype ${texts[1].updated}`,
);
finish(startedAt);
