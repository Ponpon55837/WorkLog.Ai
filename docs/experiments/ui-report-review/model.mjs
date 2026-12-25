// Exhaustive model of both questions against truth.mjs, which shares no code with formula.mjs.
// Usage: node model.mjs > model.out
import process from "node:process";
import { marksOf, partial, readBlock, reportCount, selected, unmarkedUnknown } from "./formula.mjs";
import { END, SESSIONS, START, STORIES, truthOf } from "./truth.mjs";

const out = (line) => process.stdout.write(`${line}\n`);
let failed = false;
function report(name, states, counter, first) {
  out(`${name}: states ${states}, counterexamples ${counter}${first ? `, first ${JSON.stringify(first)}` : ""}`);
}
/** Runs every state against the design and each wrong variant, and requires 0 for the design and more for each variant. */
function check(title, states, holds, design, variants) {
  out(`\n== ${title}`);
  const bad = Object.fromEntries(["design", ...Object.keys(variants)].map((name) => [name, { n: 0, first: undefined }]));
  let count = 0;
  for (const state of states()) {
    count += 1;
    for (const [name, answer] of [["design", design], ...Object.entries(variants)])
      if (!holds(state, answer(state))) {
        bad[name].n += 1;
        bad[name].first ??= state.label;
      }
  }
  report("design", count, bad.design.n, bad.design.first);
  if (bad.design.n || count < 1000) failed = true;
  for (const name of Object.keys(variants)) {
    const red = bad[name].n > 0;
    if (!red) failed = true;
    out(`wrong variant ${name}: ${red ? "RED" : "NOT RED"}, counterexamples ${bad[name].n}, first ${JSON.stringify(bad[name].first)}`);
  }
}

// ---------------------------------------------------------------- #567
/** The product's answer for a story: its reason order, from the row a Session has now. */
function noticeOf(id, story, hasRead) {
  const [before, after] = story.split("|");
  let row = { here: true, tracked: true, voided: false, seq: 1 };
  let clock = 1;

  const step = (event) => {
    clock += 1;
    if (event === "e") row.seq = clock;
    if (event === "v") Object.assign(row, { voided: true, seq: clock });
    if (event === "r") Object.assign(row, { voided: false, seq: clock });
    if (event === "d") row.here = false;
    if (event === "p") row.tracked = false;
    if (event === "t") row.tracked = true;
  };
  [...before].forEach(step);
  const read = clock;
  [...after].forEach(step);
  const reason = !row.here
    ? "missing"
    : !row.tracked
      ? "untracked"
      : row.voided
        ? "voided"
        : !hasRead
          ? "unknown"
          : row.seq > read
            ? "changed"
            : undefined;
  return reason ? [{ id, reason }] : [];
}
const SUBSETS = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2], [0, 0, 1]];
function* reportStates() {
  const names = Object.keys(STORIES);
  for (const hasRead of [true, false])
    for (const x of names)
      for (const y of names)
        for (const z of names) {
          const stories = [x, y, z].map((name) => STORIES[name]);
          const all = stories.flatMap((story, id) => noticeOf(id, story, hasRead));
          const truth = stories.map((story) => truthOf(story, hasRead));
          // `limit` cuts the list as a bounded one would be; today's product never cuts it.
          for (const limit of [Infinity, 1])
            for (const first of SUBSETS)
              for (const second of SUBSETS) {
                const complete = all.length <= limit;
                if (limit === 1 && complete) continue;
                const blocks = [first, second];
                yield {
                  label: { hasRead, x, y, z, limit: String(limit), blocks },
                  notices: all.slice(0, limit),
                  complete,
                  blocks,
                  truth,
                };
              }
        }
}
/** The screen: marks per block, whether the report says unmarked blocks are not confirmed, how often, and its count. */
function screenHolds(state, screen) {
  const { truth, blocks, notices, complete } = state;
  const listed = new Set(notices.map((n) => n.id));
  const cannot = !complete || truth.includes("unknown");
  if (screen.said !== (cannot ? 1 : 0)) return false;
  if (screen.count !== listed.size) return false;
  return blocks.every((block, i) => {
    const cited = [...new Set(block)];
    const differs = cited.filter((id) => truth[id] === "differs" && listed.has(id));
    const marks = screen.marks[i];
    if (marks.length !== differs.length || differs.some((id, k) => marks[k] !== id)) return false;
    const read = marks.length ? "review" : screen.said ? "cannot-confirm" : "unchanged";
    if (screen.read[i] !== read) return false;
    // The property a reader relies on: an unmarked block is taken for unchanged only when every source it cites is.
    return read !== "unchanged" || cited.every((id) => truth[id] === "same");
  });
}
const screen = (state, { marks, said, count } = {}) => {
  const markIds = marks ?? state.blocks.map((block) => marksOf(state.notices, block).map((m) => m.id));
  const times = said ?? (unmarkedUnknown(state.notices, state.complete) ? 1 : 0);
  return {
    marks: markIds,
    said: times,
    count: count ?? reportCount(state.notices),
    read: marks || said !== undefined
      ? markIds.map((m) => (m.length ? "review" : times ? "cannot-confirm" : "unchanged"))
      : state.blocks.map((block) => readBlock(state.notices, block, state.complete)),
  };
};
const uniq = (list) => [...new Set(list)];
check("#567 blocks to review", reportStates, screenHolds, (s) => screen(s), {
  "every block when any source changed": (s) =>
    screen(s, { marks: s.blocks.map((b) => (s.notices.some((n) => n.reason !== "unknown") ? uniq(b) : [])) }),
  "only the reason changed": (s) =>
    screen(s, { marks: s.blocks.map((b) => uniq(b).filter((id) => s.notices.some((n) => n.id === id && n.reason === "changed"))) }),
  "unknown marked on blocks": (s) =>
    screen(s, { marks: s.blocks.map((b) => uniq(b).filter((id) => s.notices.some((n) => n.id === id))) }),
  "compares the number of sources still there": (s) => {
    const lost = new Set(s.notices.filter((n) => ["missing", "voided", "untracked"].includes(n.reason)).map((n) => n.id));
    return screen(s, { marks: s.blocks.map((b) => uniq(b).filter((id) => lost.has(id))) });
  },
  "a source no block cites marks the last block": (s) => {
    const cited = new Set(s.blocks.flat());
    const orphans = s.notices.filter((n) => n.reason !== "unknown" && !cited.has(n.id)).map((n) => n.id);
    return screen(s, { marks: s.blocks.map((b, i) => [...marksOf(s.notices, b).map((m) => m.id), ...(i === 1 ? orphans : [])]) });
  },
  "a report without its read order says nothing": (s) => screen(s, { said: s.complete ? 0 : 1 }),
  "a cut list says nothing": (s) => screen(s, { said: s.notices.some((n) => n.reason === "unknown") ? 1 : 0 }),
  "the sentence on every block": (s) =>
    screen(s, { said: unmarkedUnknown(s.notices, s.complete) ? s.blocks.length : 0 }),
  "one mark for the whole section": (s) => {
    const all = uniq(s.blocks.flatMap((b) => marksOf(s.notices, b).map((m) => m.id)));
    return screen(s, { marks: s.blocks.map(() => all) });
  },
  "the report counts once per citing block": (s) =>
    screen(s, { count: s.blocks.reduce((n, b) => n + s.notices.filter((x) => b.includes(x.id)).length, 0) }),
  "a source cited twice counts twice": (s) =>
    screen(s, { marks: s.blocks.map((b) => b.filter((id) => s.notices.some((n) => n.id === id && n.reason !== "unknown"))) }),
});

// ---------------------------------------------------------------- #579
/** Every pair of the 216 kinds of Session, in each scope and page size. */
function* listStates() {
  for (const project of [undefined, "A"])
    for (const size of [1, 100])
      for (let i = 0; i < SESSIONS.length; i += 1)
        for (let j = i; j < SESSIONS.length; j += 1) {
          const sessions = [
            { ...SESSIONS[i], id: "s1" },
            { ...SESSIONS[j], id: "s2" },
          ];
          yield {
            label: { project, size, sessions: sessions.map((s) => s.label) },
            sessions,
            size,
            scope: { project, start: START, end: END },
            truth: sessions.filter((s) => s.truth && (project === undefined || s.project === project)).map((s) => s.id),
          };
        }
}
/** Reads every page from the one the link opens, as a reader would. */
function pages(rows, size, from = 1) {
  const seen = [];
  for (let page = from; (page - 1) * size < rows.length; page += 1) seen.push(...rows.slice((page - 1) * size, page * size));
  return seen.map((s) => s.id);
}
const count = (s) => s.sessions.filter((x) => selected(x, s.scope)).length;
const listBy = (test, from) => (s) => {
  const rows = s.sessions.filter((x) => test(x, s.scope));
  return { number: count(s), total: rows.length, ids: pages(rows, s.size, from) };
};
const alter = (change) => listBy((x, scope) => selected(...change(x, scope)));
const listHolds = (s, { number, total, ids }) =>
  number === s.truth.length && total === number && ids.length === number && s.truth.every((id) => ids.includes(id));
const parsed = (json) => {
  try {
    return JSON.parse(json) ?? {};
  } catch {
    return {};
  }
};
const PASS = '{"status":"passed","gaps":["x"]}';
/** The other conditions as they are, with another judgement of the verification. */
const judged = (test) => alter((x, scope) => [{ ...x, verification: test(parsed(x.verification)) ? PASS : null }, scope]);
check("#579 the list behind the number", listStates, listHolds, listBy(selected), {
  "gaps of any status": judged((v) => v.gaps?.length > 0),
  "passed with or without gaps": judged((v) => v.status === "passed"),
  "gaps present, even empty": judged((v) => v.status === "passed" && v.gaps !== undefined),
  "voided included": alter((x, scope) => [{ ...x, voided: false }, scope]),
  "paused projects included": alter((x, scope) => [{ ...x, tracked: true }, scope]),
  "no dates in the link": alter((x, scope) => [x, { ...scope, start: "", end: "~" }]),
  "the last day left out": alter((x, scope) => [x, { ...scope, end: "2026-09-12T16:00:00.000Z" }]),
  "dates read as UTC days": alter((x, scope) => [x, { ...scope, start: "2026-09-07T00:00:00.000Z", end: "2026-09-14T00:00:00.000Z" }]),
  "the project left out": alter((x, scope) => [x, { ...scope, project: undefined }]),
  "opened on page 2": listBy(selected, 2),
  "filtered after paging": (s) => {
    const rows = s.sessions.filter((x) => selected({ ...x, verification: PASS }, s.scope));
    const firstPage = rows.slice(0, s.size).filter((x) => partial(x.verification));
    return { number: count(s), total: rows.length, ids: firstPage.map((x) => x.id) };
  },
});
out(`\nresult: ${failed ? "FAILED" : "OK"}`);
process.exitCode = failed ? 1 : 0;
