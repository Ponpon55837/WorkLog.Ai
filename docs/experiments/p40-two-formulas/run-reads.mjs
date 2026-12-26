// "This computer has it" against "the Session was given it". Every order of: the Session begins, reads the rule once or
// twice, two contradictions arrive (written here or imported), another Session of the same client reads the rule; the
// report of use comes last. Exhaustive.   node run-reads.mjs
const orders = (list) => (list.length < 2 ? [list] : [...new Set(list)].flatMap((x) => { const rest = [...list]; rest.splice(rest.indexOf(x), 1); return orders(rest).map((each) => [x, ...each]); }));
const before = (order, at) => order.slice(0, Math.max(at, 0)).filter((each) => /^c/.test(each));
const DEFINITIONS = {
  "here at the report (the brief)": (order) => before(order, order.length),
  "here when the Session began": (order) => before(order, order.indexOf("begin")),
  "here at the last read in the read audit": (order) => before(order, Math.max(order.lastIndexOf("read"), order.lastIndexOf("other reads"))),
  "given to the Session and named in its report": (order) => before(order, order.lastIndexOf("read")),
  "nothing (noApplied)": () => [],
};
const all = [["begin", "read"], ["begin", "read", "read"], ["begin", "read", "other reads"], ["begin", "read", "read", "other reads"]].flatMap((list) => orders([...list, "c1", "c2"]));
console.log(`${all.length} orders, two contradictions each`);
for (const [name, seen] of Object.entries(DEFINITIONS)) {
  let unseen = 0;
  let asked = 0;
  let first;
  for (const order of all) {
    const given = before(order, order.lastIndexOf("read"));
    const has = seen(order);
    const wrong = has.filter((each) => !given.includes(each)).length;
    unseen += wrong;
    asked += given.filter((each) => !has.includes(each)).length;
    if (wrong && (!first || order.length < first.length)) first = order;
  }
  console.log(`${name}: settled though never given ${unseen}, asked though given ${asked}${first ? `; shortest ${first.join(", ")}, report` : ""}`);
}
