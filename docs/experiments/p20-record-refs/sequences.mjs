// Seeded random orders of fact changes, partial steps and reads that are paged while facts change.
import { check, drain, supported, Unsupported, walk } from "./check.mjs";
import { edgesOf, refsToOf } from "./truth.mjs";

const SESSIONS = ["a", "b", "c", "d", "e"];
const PROJECTS = ["alpha", "alpha", "alpha", "beta"]; // Most writes meet in one project, or few would be accepted.
const TEXTS = ["Close #571", "Read #0571", "Range #3-#6", "See /pull/6", "Plain"];
const HEADINGS = ["Rules", "rules", "Scope"];
const BLOCKS = ["highlights", "risks", "decisions", "nextSteps"];

/** mulberry32: the same seed gives the same sequence on every machine. */
function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function generate({ seed, steps }) {
  const random = randomOf(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const some = (list) => list.filter(() => random() < 0.5);
  const day = () => 9 + Math.floor(random() * 5); // Inside the week the reports cover.
  const session = (name) => ({
    op: "session",
    name,
    project: pick(PROJECTS),
    nextSteps: some(TEXTS),
    day: day(),
  });
  const cited = () => [...new Set([pick(SESSIONS), pick(SESSIONS)])];
  let named = 0;
  const fresh = () => `n${(named += 1)}`;
  const known = () => `n${1 + Math.floor(random() * Math.max(1, named))}`;
  const FACTS = [
    [6, () => session(pick(SESSIONS))],
    [8, () => ({ op: "resolve", session: pick(SESSIONS), resolved: [pick(TEXTS), pick(TEXTS)] })],
    [3, () => ({ op: "reopen", text: pick(TEXTS) })],
    [14, () => ({ op: "cleanup", project: pick(PROJECTS), text: pick(TEXTS), evidence: [pick(SESSIONS)] })],
    [2, () => ({ op: "rewireLink", nth: day(), newTo: pick(SESSIONS) })],
    [2, () => ({ op: "rewireLink", nth: day(), newFrom: pick(SESSIONS) })],
    [4, () => ({ op: "nextSteps", session: pick(SESSIONS), texts: some(TEXTS) })],
    [4, () => ({ op: "void", session: pick(SESSIONS), voided: random() < 0.4 })],
    [2, () => ({ op: "deleteSession", session: pick(SESSIONS) })],
    [
      8,
      () => ({
        op: "link",
        from: pick(SESSIONS),
        to: pick(SESSIONS),
        relation: pick(["related", "continues"]),
        linked: random() < 0.7,
      }),
    ],
    [3, () => ({ op: "knowledge", name: fresh(), project: pick(PROJECTS), session: pick(SESSIONS) })],
    [3, () => ({ op: "knowledge", name: fresh(), project: pick(PROJECTS), supersedes: known() })],
    [2, () => ({ op: "knowledgeStatus", knowledge: known(), status: pick(["active", "archived"]) })],
    [
      4,
      () => ({ op: "feedback", session: pick(SESSIONS), knowledge: known(), kind: pick(["applied", "contradicted"]) }),
    ],
    [
      6,
      () => ({
        op: "page",
        page: pick(["one", "two"]),
        project: "alpha",
        sections: [pick(HEADINGS), ...some(HEADINGS)].map((heading) => [heading, cited()]),
      }),
    ],
    [1, () => ({ op: "deletePage", page: pick(["one", "two"]) })],
    [
      4,
      () => {
        const sources = cited();
        const project = pick([undefined, "alpha"]);
        return { op: "report", name: fresh(), project, sources, blocks: [[pick(BLOCKS), [pick(sources)]]] };
      },
    ],
    [1, () => ({ op: "deleteReport", report: known() })],
    [3, () => ({ op: "candidate", name: fresh(), session: pick(SESSIONS) })],
    [2, () => ({ op: "decide", candidate: known(), decision: pick(["accept", "reject"]) })],
    [1, () => ({ op: "moveSession", session: pick(SESSIONS), project: pick(PROJECTS) })],
    // Not `{}`: the product cannot save over a page whose sections are an object ("sections is not iterable").
    [
      1,
      () => ({
        op: "raw",
        name: `knowledge_page:${pick(["one", "two"])}`,
        set: { sections_json: pick(["", "[{", "[]"]) },
      }),
    ],
  ];
  const total = FACTS.reduce((sum, [weight]) => sum + weight, 0);
  const fact = () => {
    let at = random() * total;
    return FACTS.find(([weight]) => (at -= weight) < 0)[1]();
  };
  const write = (each) => ({ do: "write", fact: each });
  const sequence = [
    ...["alpha", "beta"].map((project) => write({ op: "project", project })),
    ...SESSIONS.map((name) => write(session(name))),
  ];
  while (sequence.length < steps) {
    const roll = random();
    if (roll < 0.7) sequence.push(write(fact()));
    else if (roll < 0.8) sequence.push({ do: "step", limit: 1 + Math.floor(random() * 3) });
    else if (roll < 0.92) sequence.push({ do: "check", stepLimit: 1 + Math.floor(random() * 5) });
    else
      sequence.push({
        do: "walk",
        session: pick(SESSIONS),
        limit: 1 + Math.floor(random() * 2),
        facts: [fact(), fact()],
      });
  }
  return [...sequence, { do: "check", stepLimit: 3 }];
}

/** Whatever is a reference at every page is listed once; nothing is listed that never was one. */
function walkProblems(driver, { session, limit, facts }) {
  const dstId = driver.world.idOf(`session:${session}`);
  if (!dstId) return [];
  const target = { dstType: "session", dstId };
  const seen = [];
  const note = () => {
    drain(driver);
    const stored = driver.world.facts();
    const { items } = refsToOf(stored, edgesOf(stored), target);
    seen.push(new Set(items.map((item) => JSON.stringify([item.role, item.srcType, item.srcId]))));
  };
  note();
  const waiting = [...facts];
  const pages = walk(driver, target, limit, () => {
    const next = waiting.shift();
    if (next) driver.writeFact(next);
    note();
  });
  const listed = pages.flatMap((page) =>
    page.items.map((item) => JSON.stringify([item.role, item.srcType, item.srcId])),
  );
  const problem = (detail) => [{ kind: "paging while facts change", detail }];
  if (new Set(listed).size !== listed.length) return problem("a reference is listed twice");
  if ([...seen[0]].some((key) => seen.every((keys) => keys.has(key)) && !listed.includes(key)))
    return problem("a reference that never changed is not listed");
  return listed.some((key) => !seen.some((keys) => keys.has(key))) ? problem("a listed reference never was one") : [];
}

function apply(driver, entry, stats) {
  if (entry.do === "write") {
    const { outcome } = driver.writeFact(entry.fact);
    if (outcome === "unsupported") throw new Unsupported(`writeFact ${entry.fact.op}`);
    if (outcome === "done") stats[entry.fact.op] = (stats[entry.fact.op] ?? 0) + 1;
    return [];
  }
  if (entry.do === "step") return supported(driver.step(entry.limit), "step") && [];
  return entry.do === "walk" ? walkProblems(driver, entry) : check(driver, entry);
}

/** The first difference of a sequence: { index, problem }, or undefined. */
export function firstDifference(Driver, sequence, stats = {}) {
  const driver = Driver.open();
  try {
    for (const [index, entry] of sequence.entries()) {
      let problems;
      try {
        problems = apply(driver, entry, stats);
      } catch (error) {
        if (error instanceof Unsupported) throw error;
        problems = [{ kind: "threw", detail: error.message }];
      }
      if (problems.length > 0) return { index, problem: problems[0] };
    }
    return undefined;
  } finally {
    driver.close();
  }
}

/** Drops ever smaller parts while the same kind of difference stays (delta debugging). */
export function shrink(sequence, fails) {
  let shortest = sequence;
  for (let size = Math.ceil(shortest.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2))
    for (let at = 0; at < shortest.length;) {
      const candidate = [...shortest.slice(0, at), ...shortest.slice(at + size)];
      if (fails(candidate)) shortest = candidate;
      else at += size;
    }
  return shortest;
}
