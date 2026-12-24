// A1: every way the three columns change, through the built product. Per case: what the columns say, what the rule says
// (both expected by hand), and whether they agree. A wrong version of the rule must break a hand-written expectation.
import { check, Computer, day, finish, mutant } from "./lib.mjs";
import { columns, derived } from "./derive.mjs";

const none = { at: null, session: null, review: false };
/** A: applied by one Session, then edited, so its row is newer. B: contradicted by another. Then A's file into B. */
function imported(strategy) {
  const a = new Computer().track();
  const k = a.knowledge();
  const [s, t] = [a.session(day(2)), a.session(day(4))];
  const b = new Computer(a.root);
  b.import(a.export());
  b.report(t, "contradicted", k);
  a.report(s, "applied", k);
  a.store.updateKnowledge({ projectRoot: a.root, knowledgeId: k, title: "Rule, edited" });
  b.import(a.export(), strategy);
  return { b, k, s };
}
/** Each builds a world and answers [db, knowledge id, columns expected, rule expected]. `S` marks a changed answer. */
const cases = {
  "applied by a Session": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const s = c.session(day(3));
    c.report(s, "applied", k);
    const same = { at: day(3), session: s, review: false };
    return [c, k, same, same];
  },
  "an older Session applies later": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const [s, old] = [c.session(day(5)), c.session(day(2))];
    c.report(s, "applied", k);
    c.report(old, "applied", k);
    const same = { at: day(5), session: s, review: false };
    return [c, k, same, same];
  },
  "contradicted after a confirmation": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const [s, t] = [c.session(day(2)), c.session(day(4))];
    c.report(s, "applied", k);
    c.report(t, "contradicted", k);
    const same = { at: day(2), session: s, review: true };
    return [c, k, same, same];
  },
  "contradicted, then applied at the same instant (tie)": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const [s, t] = [c.session(day(4)), c.session(day(4))];
    c.report(t, "contradicted", k);
    c.report(s, "applied", k);
    const same = { at: day(4), session: s, review: false };
    return [c, k, same, same];
  },
  "a person confirms a contradicted item": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    c.report(c.session(day(4)), "contradicted", k);
    const at = c.confirm(k);
    const same = { at, session: null, review: false };
    return [c, k, same, same];
  },
  "one Session applied, later says contradicted": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const s = c.session(day(4));
    c.report(s, "applied", k);
    c.report(s, "contradicted", k);
    return [c, k, { at: day(4), session: s, review: false }, { at: day(4), session: s, review: true }];
  },
  "the confirming Session is voided": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const [s, t] = [c.session(day(2)), c.session(day(4))];
    c.report(s, "applied", k);
    c.report(t, "applied", k);
    c.void(t);
    return [c, k, { at: day(4), session: t, review: false }, { at: day(2), session: s, review: false }];
  },
  "the contradicting Session is voided": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const t = c.session(day(4));
    c.report(t, "contradicted", k);
    c.void(t);
    return [c, k, { ...none, review: true }, none];
  },
  "voided, then restored": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const t = c.session(day(4));
    c.report(t, "applied", k);
    c.void(t);
    c.void(t, false);
    const same = { at: day(4), session: t, review: false };
    return [c, k, same, same];
  },
  "the last confirming Session is deleted": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const [s, t] = [c.session(day(2)), c.session(day(4))];
    c.report(s, "applied", k);
    c.report(t, "applied", k);
    c.remove(t);
    return [c, k, none, { at: day(2), session: s, review: false }];
  },
  "the contradicting Session is deleted": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const t = c.session(day(4));
    c.report(t, "contradicted", k);
    c.remove(t);
    return [c, k, { ...none, review: true }, none];
  },
  "a person's confirmation is reversed": () => {
    const c = new Computer().track();
    const k = c.knowledge();
    const s = c.session(day(4));
    c.report(s, "applied", k);
    const since = c.confirm(k);
    c.store.knowledgeService.withdrawConfirmation(c.projectId, k, since);
    const same = { at: day(4), session: s, review: false };
    return [c, k, same, same];
  },
  "an import (merge) keeps this computer's row and takes the reports": () => {
    const { b, k, s } = imported("merge");
    return [b, k, { ...none, review: true }, { at: day(2), session: s, review: true }];
  },
  "an import (newer wins) takes a row that knows fewer reports": () => {
    const { b, k, s } = imported("newer-wins");
    return [b, k, { at: day(2), session: s, review: false }, { at: day(2), session: s, review: true }];
  },
};

const same = (x, y) => x.at === y.at && x.session === y.session && x.review === y.review;
const built = Object.entries(cases).map(([name, build]) => [name, ...build()]);
let changed = 0;
for (const [name, c, k, wantColumns, wantRule] of built) {
  const [gotColumns, gotRule] = [columns(c.db, k), derived(c.db, k)];
  const agrees = same(wantColumns, wantRule);
  if (!agrees) changed += 1;
  check(
    name,
    same(gotColumns, wantColumns) && same(gotRule, wantRule),
    agrees ? "same answer" : "ANSWER CHANGES" + (same(gotRule, wantRule) ? "" : JSON.stringify([gotColumns, gotRule])),
  );
}
check("cases where the answer changes", changed === 7, `${changed} of ${built.length}`);

for (const [name, options] of Object.entries({
  "voided Sessions still count": { voided: false },
  "a tie counts as a contradiction (>= for >)": { tie: ">=" },
  "two kinds from one Session are ignored": { bothKinds: false },
  "a report without a Session is not valid": { manual: false },
  "reversed reports still count": { reversed: false },
}))
  mutant(
    name,
    built.filter(([, c, k, , want]) => !same(derived(c.db, k, options), want)).map(([caseName]) => caseName),
  );
finish();
