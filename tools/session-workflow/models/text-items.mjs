// Who put each item of a text field there (#747). A text is one item; a list has many.
//   mark'(f) = { d(x) : x in new and ( x in old ? d(x) in mark : the writer is an Agent ) }     for every local write
//   told(f)  <=> the writer is an Agent and some x in old\new has d(x) not in mark
// Oracle: origin(x) = the writer of the latest arrival of x in the field. An import writes the field and leaves the marks.
let seed = 1; const rnd = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
const WORDS = ["a", "b", "c", "d", "e"];
const RULES = {
  now: (m, o, n, w) => new Set(n.filter((x) => (o.includes(x) ? m.has(x) : w === "agent"))),
  keepsOnPerson: (m, o, n, w) => (w === "agent" ? RULES.now(m, o, n, w) : m), // M2: a person's write leaves the marks
  wholeField: (m, o, n, w) => (w !== "agent" ? m : o.every((x) => m.has(x)) || !o.some((x) => n.includes(x)) ? new Set(n) : m), // as built: M4, L1
  agentTakesAll: (m, o, n, w) => (w === "agent" ? new Set(n) : RULES.now(m, o, n, w)), // sending an item back makes it the Agent's
};
// `imports`: "move" = an import of a changed field moves the marks by the same formula; "leave" = it does not touch them.
function judge(rule, writers, segments, imports = "move") {
  const out = { missed: 0, extra: 0 };
  for (let s = 1; s <= segments; s++) {
    seed = s * 104729; let field = [], origin = new Map(), mark = new Set();
    for (let i = 0; i < 12; i++) {
      const w = writers[rnd(writers.length)], next = WORDS.filter(() => rnd(2) === 0);
      const lost = field.filter((x) => !next.includes(x));
      const truth = w === "agent" && lost.some((x) => origin.get(x) !== "agent");
      const told = rule === "wholeField" ? w === "agent" && lost.length > 0 && !field.every((x) => mark.has(x)) : w === "agent" && lost.some((x) => !mark.has(x));
      if (truth && !told) out.missed++; if (told && !truth) out.extra++;
      if (w !== "import" || imports === "move") mark = RULES[rule](mark, field, next, w);
      origin = new Map(next.map((x) => [x, field.includes(x) ? origin.get(x) : w])); field = next;
    }
  }
  return out;
}
const all = ["agent", "web", "import"], N = 20000; let bad = 0;
const good = judge("now", all, N);
console.log(`隨機 ${N}`); console.log(`遺失 ${good.missed}`); console.log(`多說 ${good.extra}`); if (good.missed || good.extra) bad = 1;
const verdict = (v) => (v.missed || v.extra ? "紅" : "綠"), say = (v) => `（漏說 ${v.missed}、多說 ${v.extra}）`;
const base = judge("wholeField", all, N, "leave"); console.log(`基準 整欄一個標記 ${verdict(base)}`, ); console.log(say(base));
for (const [name, r, im] of [["人寫入時不動標記", "keepsOnPerson", "move"], ["Agent 送回的都算它的", "agentTakesAll", "move"], ["匯入不動標記", "now", "leave"]]) {
  const v = judge(r, all, N, im); console.log(`錯版 ${name} ${verdict(v)}`); console.log(say(v)); }
process.exit(bad);
