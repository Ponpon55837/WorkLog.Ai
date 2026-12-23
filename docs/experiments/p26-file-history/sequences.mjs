// Seeded sequences of writes, compared with the truth after every step, and their shrinking.
// Every step names its Session or project and does nothing when it is absent, so any subsequence is a valid sequence:
// shrinking needs no replay of preconditions.
import { canonical, checkCursorBinding, checkList } from "./check.mjs";
import { truthOf } from "./truth.mjs";

const HOT = ["src/lamp.ts", "src/Lamp.ts", "src/beam.ts", "SRC/beam.ts", "src/lens.ts", "docs/readme.md"];
const UNICODE = ["src/caf\u00e9.ts", "src/cafe\u0301.ts", "src/lamp.ts:12", "src/J\u030c.ts", "src/\u01f0.ts"];
const STATUSES = ["passed", "failed", "not_run", "in_progress"];
const PROJECTS = ["alpha", "beta"];

/** mulberry32: a 32-bit seed gives the whole sequence. */
function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function hotPaths(unicode) {
  return unicode ? [...HOT, ...UNICODE] : HOT;
}

export function generate({ seed, steps, bulk = 60, unicode = true }) {
  const random = randomOf(seed);
  const below = (count) => Math.floor(random() * count);
  const pick = (list) => list[below(list.length)];
  const paths = hotPaths(unicode);
  // Few distinct times, so many Sessions share one.
  const time = () => new Date(Date.UTC(2026, 0, 1 + below(6), 12)).toISOString();
  const files = () => {
    const chosen = [...new Set(Array.from({ length: 1 + below(3) }, () => pick(paths)))];
    const filler = random() < 0.25 ? bulk - chosen.length : below(3);
    return [...chosen, ...Array.from({ length: filler }, (_, index) => `src/bulk/file-${index}.ts`)];
  };
  let local = 0;
  let foreign = 0;
  const session = (id) => ({ id, at: time(), files: files(), status: pick(STATUSES), pending: below(3) });
  const some = () => (foreign > 0 && random() < 0.2 ? `i${below(foreign)}` : `s${below(Math.max(local, 1))}`);
  const imported = new Map(PROJECTS.map((project) => [project, []]));
  const makers = [
    [6, () => ({ op: "finalize", project: pick(PROJECTS), ...session(`s${local++}`) })],
    [4, () => ({ op: "files", id: some(), files: files() })],
    [3, () => ({ op: "rename", id: some(), from: pick(paths), to: pick(paths) })],
    [2, () => ({ op: "void", id: some() })],
    [2, () => ({ op: "restore", id: some() })],
    [3, () => ({ op: "retime", id: some(), at: time() })],
    [
      2,
      () => {
        // The whole list again with one more: every import but the first repeats Sessions.
        const project = pick(PROJECTS);
        imported.get(project).push(session(`i${foreign++}`));
        return { op: "import", project, sessions: [...imported.get(project)] };
      },
    ],
    [1, () => ({ op: "delete", id: some() })],
  ];
  const weighted = makers.flatMap(([weight, make]) => Array(weight).fill(make));
  const sequence = PROJECTS.map((project) => ({ op: "project", project }));
  while (sequence.length < steps) sequence.push(pick(weighted)());
  return sequence;
}

/** A walk that reads one page after every write, and what is still promised about it when it ends. */
class OpenWalk {
  constructor(driver, query, pageSize) {
    this.driver = driver;
    this.query = query;
    this.pageSize = pageSize;
    this.restart();
  }

  restart() {
    this.cursor = undefined;
    this.listed = [];
    this.stable = undefined;
    this.retimed = new Set();
  }

  /** Called after each write. Promised: a Session that stayed a member at one completion time is listed exactly once. */
  next(step) {
    const truth = truthOf(this.driver.facts(), this.query);
    if (step.op === "retime") this.retimed.add(step.id);
    const now = new Map(truth.members.map((id) => [id, truth.completedAt[id]]));
    this.stable ??= new Map(now);
    for (const [id, at] of this.stable) if (now.get(id) !== at || this.retimed.has(id)) this.stable.delete(id);
    const { project, path, mode } = this.query;
    const result = this.driver.read({ project, paths: [path], mode, cursor: this.cursor, pageSize: this.pageSize });
    if (result.outcome === "unsupported") return [];
    if (result.outcome !== "ok") return [{ kind: "open walk", actual: result.outcome, expected: "ok" }];
    const [file] = result.files;
    const problems = file.items
      .filter((item) => !now.has(item.id))
      .map((item) => ({ kind: "open walk lists a Session that is no member now", actual: item.id, expected: "" }));
    this.listed.push(...file.items.map((item) => item.id));
    this.cursor = file.nextCursor;
    if (this.cursor !== undefined) return problems;
    for (const id of this.stable.keys())
      if (!this.listed.includes(id)) problems.push({ kind: "open walk misses a stable Session", actual: id });
    for (const [index, id] of this.listed.entries())
      if (this.listed.indexOf(id) !== index && !this.retimed.has(id))
        problems.push({ kind: "open walk repeats a Session whose time did not change", actual: id });
    this.restart();
    return problems;
  }
}

/** Applies a sequence; returns the first difference with its step, or undefined. `stats` counts what was compared. */
export function firstDifference(createDriver, sequence, { maxRows, unicode = true, modes = ["key", "exact"], stats }) {
  const driver = createDriver();
  try {
    const walks = [];
    for (const [index, step] of sequence.entries()) {
      driver.apply(step);
      const problems = [];
      const known = new Set(sequence.slice(0, index + 1).filter((row) => row.op === "project").map((row) => row.project));
      for (const project of known) {
        for (const path of [...hotPaths(unicode), "src/bulk/file-3.ts", "src/never.ts"]) {
          for (const mode of modes) {
            const { problems: found } = checkList(driver, { project, path, mode, maxRows });
            problems.push(...found);
            if (stats) stats.lists += 1;
          }
        }
        if (step.op === "project")
          for (const mode of modes)
            for (const pageSize of [1, 2])
              walks.push(new OpenWalk(driver, { project, path: "src/lamp.ts", mode, maxRows }, pageSize));
        const from = { project, path: "src/lamp.ts", mode: "key" };
        const lists = truthOf(driver.facts(), { ...from, maxRows });
        if (lists.members.length > 1) {
          const others = [{ ...from, path: "src/lens.ts" }, ...(modes.includes("exact") ? [{ ...from, mode: "exact" }] : [])];
          problems.push(...checkCursorBinding(driver, from, others).problems);
        }
      }
      for (const walk of walks) problems.push(...walk.next(step));
      if (stats) stats.steps += 1;
      if (problems.length > 0) return { index, step, problem: problems[0] };
    }
    return undefined;
  } finally {
    driver.close();
  }
}

/** Removes ever smaller runs of steps, then of list entries, while `fails` still holds (greedy, 1-minimal at the end). */
export function shrink(sequence, fails) {
  const shorter = (list, rebuild) => {
    let current = list;
    for (let size = Math.ceil(current.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
      let from = 0;
      while (from < current.length) {
        const candidate = [...current.slice(0, from), ...current.slice(from + size)];
        if (candidate.length < current.length && fails(rebuild(candidate))) {
          current = candidate;
          if (size > current.length) break;
        } else from += size;
      }
    }
    return current;
  };
  let steps = sequence;
  for (;;) {
    const before = canonical(steps);
    steps = shorter(steps, (candidate) => candidate);
    for (let index = 0; index < steps.length; index += 1) {
      for (const field of ["files", "sessions"]) {
        if (!steps[index][field]) continue;
        const replaced = (list) => steps.map((step, at) => (at === index ? { ...step, [field]: list } : step));
        steps = replaced(shorter(steps[index][field], replaced));
      }
    }
    if (canonical(steps) === before) return steps;
  }
}
