import { locate, WORK_BUDGET } from "./model.mjs";
import { SEARCHES, OPENINGS } from "./cases.mjs";
import { VOCABULARY } from "./truth.mjs";
import { World } from "./world.mjs";

function withWorld(run) {
  const world = new World();
  try {
    return run(world);
  } finally {
    world.close();
  }
}

const rowsOf = (world, answer) => {
  const names = new Map([...world.ids].map(([page, id]) => [id, page]));
  return answer.items.flatMap((item) => [
    ...(item.titleMatched ? [`${names.get(item.pageId)}^`] : []),
    ...item.sections.map(({ index }) => `${names.get(item.pageId)}#${index}`),
  ]);
};

export function runCases(bug) {
  const failures = [];
  for (const { name, changes, query, want } of SEARCHES)
    withWorld((world) => {
      changes.forEach((change) => world.apply(change));
      const rows = rowsOf(world, world.search(query, { bug }));
      if (JSON.stringify(rows) !== JSON.stringify(want)) failures.push(`${name}: ${JSON.stringify(rows)}, by hand ${JSON.stringify(want)}`);
      failures.push(...world.check(query, { bug }).map((problem) => `${name}: ${problem}`));
    });
  for (const { name, changes, then, want } of OPENINGS)
    withWorld((world) => {
      changes.forEach((change) => world.apply(change));
      const before = world.state();
      const answer = world.search(["backup"], { bug });
      then.forEach((change) => world.apply(change));
      const item = answer.items[0];
      const page = world.store.listKnowledgePages({}).items.find(({ id }) => id === item?.pageId);
      const landing = item?.sections[0] && locate(page, { ...item.sections[0], version: item.version }, bug);
      if (JSON.stringify(landing) !== JSON.stringify(want)) failures.push(`open, ${name}: ${JSON.stringify(landing)}, by hand ${JSON.stringify(want)}`);
      failures.push(...world.openAll(answer, before, bug).map((problem) => `open, ${name}: ${problem}`));
    });
  return failures;
}

function random(seed) {
  let state = seed * 2654435761;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

/** One seeded history: after each change three searches, a cut one, and every row opened after later changes. */
export function runSequence(seed, { bug, steps = 30 } = {}) {
  const next = random(seed);
  const pick = (list) => list[next(list.length)];
  const words = (most) => Array.from({ length: 1 + next(most) }, () => pick(VOCABULARY));
  let uid = 0;
  let fresh = 0;
  const newSection = () => ({ uid: `u${(uid += 1)}`, heading: next(4) === 0 ? [pick(VOCABULARY)] : [pick(VOCABULARY), `h${(fresh += 1)}`], words: words(next(8) === 0 ? 300 : 5) });
  const counts = { searches: 0, cut: 0, openings: 0, inherited: 0, rows: 0 };
  const failures = withWorld((world) => {
    const problems = [];
    let minute = 0;
    for (const project of ["apiary", "orchard", "meadow"]) world.apply({ op: "project", project, status: "tracked" });
    let pending;
    for (let step = 0; step < steps && problems.length === 0; step += 1) {
      minute += next(2);
      const state = world.state();
      const live = [...state.pages.values()];
      const writable = live.filter((page) => state.projects.get(page.project).status === "tracked");
      const kind = next(10);
      if (kind === 0) {
        const project = pick(["apiary", "orchard", "meadow"]);
        world.apply({ op: "project", project, minute, status: state.projects.get(project).status === "tracked" ? "paused" : "tracked" });
      } else if (kind === 1 && writable.length > 0) world.apply({ op: "delete", page: pick(writable).page, minute });
      else if (kind < 6 && writable.length > 0) {
        const page = pick(writable);
        const sections = [...page.sections];
        const at = next(sections.length);
        const edit = next(6);
        let title = page.title;
        if (edit === 0) title = words(2);
        else if (edit === 1) sections.push(...sections.splice(at, 1));
        else if (edit === 2) sections[at] = { ...sections[at], words: words(5) };
        else if (edit === 3) sections[at] = { ...sections[at], heading: [pick(VOCABULARY), `h${(fresh += 1)}`] };
        else if (edit === 4 && sections.length > 1) sections.splice(at, 1);
        else if (sections.length < 8) {
          // A repeated heading, never one a removed section had: a heading is the section's identity (README, limits).
          const section = newSection();
          sections.splice(at, 0, next(2) === 0 ? { ...section, heading: sections[at].heading } : { ...section, heading: [pick(VOCABULARY), `h${(fresh += 1)}`] });
        }
        world.apply({ op: "write", page: page.page, project: page.project, title, sections, minute });
      } else {
        const open = [...state.projects].filter(([, project]) => project.status === "tracked").map(([name]) => name);
        if (open.length > 0)
          world.apply({ op: "write", page: `p${step}`, project: pick(open), title: words(2), sections: Array.from({ length: 1 + next(5) }, newSection), minute });
      }
      if (pending) {
        problems.push(...world.openAll(pending.answer, pending.before, bug).map((problem) => `open: ${problem}`));
        counts.openings += pending.answer.items.reduce((sum, item) => sum + item.sections.length, 0);
      }
      for (let index = 0; index < 3; index += 1) {
        const query = [...new Set(words(3).map((word) => (/^[a-z]{5,}$/.test(word) && next(3) === 0 ? word.slice(0, 4) : word)))];
        const budget = index === 2 ? 500 + next(12_000) : WORK_BUDGET;
        problems.push(...world.check(query, { budget, bug }).map((problem) => `${query.join(" ")}: ${problem}`));
        const answer = world.search(query, { budget, bug });
        counts.searches += 1;
        counts.cut += answer.completeness.state === "partial" ? 1 : 0;
        counts.rows += answer.items.length;
        if (index === 0 && next(2) === 0) pending = { answer, before: world.state() };
      }
    }
    counts.inherited = world.inherited;
    return problems;
  });
  return { failures, counts };
}
