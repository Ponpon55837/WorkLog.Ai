// Formula one on the lab of `../p40-reconfirm/`: a report of use carries `seen` as a confirmation does, and one line
// settles both. Run a script of that lab with it:
//   node --import ./settle.mjs ../p40-reconfirm/run-model.mjs 2,2      (or run-walk.mjs, run-upgrade.mjs)
//   settled(r) = some valid e in confirmations + uses : r in seen(e); seen(e) empty (NULL): r.at <= e.at
//   seen(e)    = every contradiction valid here at the write, settled or not
// WRONG=<name> is a wrong version; the names of the earlier round still work in run-walk.
import { edit } from "./edits.mjs";

const WRONG = process.env.WRONG;
const is = (name) => WRONG === name;
export const WRONGS = ["uses compare times", "a use settles nothing", "only the unsettled are recorded", "the first list stays"];
const union = "(x, y) => (x === null || x === undefined ? y : y === null || y === undefined ? x : [...new Set([...x, ...y])].sort())";

edit({
  "/packages/storage/dist/project-data-transfer.js": [
    // Lists of one report from two computers are joined, not compared: they are no conflict of a person.
    ["    ...REQUEST_DERIVED_FIELDS,\n};", '    knowledge_feedback: ["seen_json"],\n$&'],
    ['equalRows("knowledge_feedback", current, row, ["reversed_at"])', 'equalRows("knowledge_feedback", current, row, ["reversed_at", "seen_json"])'],
  ],
  "/p40-reconfirm/formula.mjs": [
    ["return used.some(({ at }) => at >= x.at);", is("uses compare times") ? "$&" : is("a use settles nothing") ? "return false;" : "return used.some((e) => saw(e, x));"],
    ["new Map(confirms.filter(", "new Map([...confirms, ...used].filter("],
  ],
  "/p40-reconfirm/proto.mjs": [
    ['if (kind === "manual_confirm" && !proto.old) {', `if (kind !== "contradicted" && !proto.old) {`],
    ['import { rederive, validReports } from "./formula.mjs";', 'import { derive, rederive, validReports } from "./formula.mjs";'],
    [
      "const seen = [...new Set(against.map(",
      is("only the unsettled are recorded")
        ? `const past = validReports(db, knowledgeId).filter((each) => each.id !== id);
      const open = against.filter((x) => derive([...past.filter((each) => each.kind !== "contradicted" || each.session === x.session)]).review);
      const seen = [...new Set(open.map(`
        : "$&",
    ],
    ["OR kind = 'manual_confirm')", "OR kind <> 'contradicted')"],
    ["occurred_at AS at, reversed_at AS reversed FROM knowledge_feedback WHERE id = ?1", "occurred_at AS at, reversed_at AS reversed, seen_json AS seen FROM knowledge_feedback WHERE id = ?1"],
    [
      "if (at !== here.at || reversed !== here.reversed)",
      `const list = (text) => (text === null || text === undefined ? null : JSON.parse(text));
        const joined = ${is("the first list stays") ? "list(here.seen)" : `(${union})(list(here.seen), list(row.seen_json))`};
        const seen = joined === null ? null : JSON.stringify(joined);
        if (seen !== here.seen) db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE id = ?").run(seen, here.id);
        $&`,
    ],
  ],
  // The truth of the random histories: what a computer had met at the use, never the column.
  "/p40-reconfirm/run-walk.mjs": [
    ["!uses.some((use) => use.at >= at)", "!uses.some((use) => (use.met ? use.met.has(s) : use.at >= at))"],
    ["if (!was || fact.at < was.at) one.facts.set(key, fact);", "const met = was?.met && fact.met ? new Set([...was.met, ...fact.met]) : (was?.met ?? fact.met);\n  one.facts.set(key, { ...(was && was.at <= fact.at ? was : fact), met });"],
    ["{ type: kind, k, s, at });", '{ type: kind, k, s, at, met: kind === "applied" && !one.old ? met(one, k) : undefined });'],
  ],
  "/p40-reconfirm/run-model.mjs": [
    [
      "return ![0, 1].some((t) => t >= s && events.some(({ op }, i) => mask & (1 << i) && op === t) && !voidIn(events, mask, t) && !contradictedIn(events, mask, t));",
      "return ![0, 1].some((t) => events.some(({ op, past }, i) => mask & (1 << i) && op === t && contradictedIn(events, past, s)) && !voidIn(events, mask, t) && !contradictedIn(events, mask, t));",
    ],
    ["const empty = () => ({", "const empty = () => ({ uses: [null, null],"],
    [
      "if (op < 4) (out.reports |= 1 << op),",
      `if (op < 2) out.uses = rows.uses.with(op, ${`[0, 1].filter((s) => valid(rows, s)${is("only the unsettled are recorded") ? " && !settledIn(rows, s)" : ""})`});\n  $&`,
    ],
    ["let seen = [0, 1].filter((s) => valid(rows, s));", `let seen = [0, 1].filter((s) => valid(rows, s)${is("only the unsettled are recorded") ? " && !settledIn(rows, s)" : ""});`],
    ["    reports: a.reports | b.reports,", `$&\n    uses: [0, 1].map((t) => ${is("the first list stays") ? "a.uses[t] ?? b.uses[t]" : `(${union})(a.uses[t], b.uses[t])`}),`],
    [
      "![0, 1].some((t) => t >= s && rows.reports & (1 << t) && !rows.voids[t][1] && !valid(rows, t))",
      `![0, 1].some((t) => ${is("uses compare times") ? "t >= s" : is("a use settles nothing") ? "false" : "rows.uses[t]?.includes(s)"} && rows.reports & (1 << t) && !rows.voids[t][1] && !valid(rows, t))`,
    ],
    ["function answer(rows) {", "const settledIn = (rows, s) => live(rows).some(([, { seen }]) => seen.includes(s)) || [0, 1].some((t) => rows.uses[t]?.includes(s) && !rows.voids[t][1] && !valid(rows, t));\n$&"],
    // The state now holds, for each use, the list in the row and what the computers had met.
    [
      "return [left[m], r.reports, f[0],",
      `const metAtUse = [0, 1].map((t) => [0, 1].filter((s) => events.some(({ op, past }, i) => met[m] & (1 << i) && op === t && contradictedIn(events, past, s))).join("") || "-");
    return [r.uses.map((u) => (u === null ? "n" : u.join(""))).join("/"), metAtUse.join("/"), left[m], r.reports, f[0],`,
    ],
  ],
});
