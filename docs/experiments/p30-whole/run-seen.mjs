// node run-seen.mjs: is "last contradiction > last confirmation" the case of `seen_json` with every value NULL?
// Every set of up to four reports of one item: two Sessions (one report of each kind) and persons, at three times.
const TIMES = [1, 2, 3];
const REPORTS = [];
for (const at of TIMES) {
  for (const session of ["A", "B"]) for (const kind of ["contradicted", "applied"]) REPORTS.push({ session, kind, at });
  REPORTS.push({ session: null, kind: "confirm", at });
}
const conflicted = (one, all) => one.session !== null && all.some((o) => o.session === one.session && o.kind !== one.kind);
const phase3 = (all) => {
  const last = (list) => Math.max(0, ...list.map(({ at }) => at));
  return (
    last(all.filter(({ kind }) => kind === "contradicted")) >
    last(all.filter((one) => one.kind !== "contradicted" && !conflicted(one, all)))
  );
};
/** `sees` says what a NULL confirmation saw; `later` and `counts` are the two words the sentence leaves open. */
const phase4 = ({ sees, later, counts }) => (all) =>
  all.some(
    (c) =>
      c.kind === "contradicted" &&
      !all.some((p) => p.kind === "confirm" && sees(p, c)) &&
      !all.some((a) => a.kind === "applied" && a.session !== c.session && counts(a, all) && later(a, c)),
  );
const after = (a, c) => a.at > c.at;
const notBefore = (a, c) => a.at >= c.at;
const any = () => true;
const clean = (a, all) => !conflicted(a, all);
const READINGS = {
  "NULL saw nothing": { sees: () => false, later: after, counts: any },
  "NULL saw what is not later than it, the rest as written": { sees: notBefore, later: after, counts: any },
  "and a use at the same time counts": { sees: notBefore, later: notBefore, counts: any },
  "and a conflicted use does not count": { sees: notBefore, later: notBefore, counts: clean },
};
const sets = [];
(function grow(from, chosen) {
  sets.push(chosen);
  if (chosen.length === 4) return;
  for (let n = from; n < REPORTS.length; n += 1) {
    const one = REPORTS[n];
    // One report per kind and Session, one of a person per time.
    if (one.session !== null && chosen.some((o) => o.session === one.session && o.kind === one.kind)) continue;
    grow(n + 1, [...chosen, one]);
  }
})(0, []);
const text = (all) => all.map(({ session, kind, at }) => `${session ?? "person"} ${kind} t${at}`).join(", ");
console.log(`${sets.length} sets of reports`);
for (const [name, reading] of Object.entries(READINGS)) {
  const rule = phase4(reading);
  const wrong = sets.filter((all) => rule(all) !== phase3(all)).sort((a, b) => a.length - b.length);
  console.log(`${name}: ${wrong.length} differ${wrong.length ? `; least: ${text(wrong[0])} (phase 3 ${phase3(wrong[0])})` : ""}`);
}
