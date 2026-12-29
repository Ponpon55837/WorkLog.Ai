/**
 * The order of a page's versions proposed in 75d594355, in every short history of a few computers. A version is a text
 * saved over the text its page showed. Computers differ by how far their clock is off, and may still be at 1.7.
 *
 * The reference answer never reads a time: a text that was saved over is not shown again while the text that was saved
 * over it is there, and two computers with the same versions show one text.
 */
export type SaveRule = "now" | "after the last" | "after every one";
export interface Setting {
  /** How far each computer's clock is off, in steps. */
  clocks: readonly number[];
  /** The computers still at 1.7 when the history starts; a step upgrades one. */
  released: readonly number[];
  /** `after the last` is the proposal: max(now, the version with the largest number + 1). */
  save: SaveRule;
  /**
   * What an import compares where neither history holds the other: the times of the two `current` versions (the
   * proposal), or first the latest time in each `history`: a page's text was saved, or chosen, over all it holds.
   */
  compare: "current" | "history";
  /** Starts with A holding a version of 1.7 dated 100 steps before the one it was saved over, which B holds alone. */
  legacy?: boolean;
  /** Which of two versions of one time has the greater ID: the later or the earlier made. */
  laterIdLast: boolean;
}
export const WRONGS = [
  "overwritten text shown again",
  /** The same where a computer with the proposal made the later save. */
  "text saved by the proposal lost",
  "one history, two texts",
] as const;
export type Wrong = (typeof WRONGS)[number];

interface Version {
  id: number;
  at: number;
  /** The versions whose text the saver, or those before in line, had on the page: bits. */
  over: number;
  released: boolean;
}
interface Computer {
  released: boolean;
  /** Version IDs, by number from 1. */
  order: readonly number[];
  /** The version whose text the page shows; -1 for a page not written yet. */
  shown: number;
}
type Step = { kind: "save" | "upgrade"; at: number; from?: undefined } | { kind: "import"; from: number; to: number };

const NAMES = "ABCD";
const has = (set: number, id: number) => (set & (1 << id)) !== 0;

export interface Found {
  histories: number;
  wrong: Record<Wrong, { count: number; shortest: string }>;
}

export function walkPageOrder({ clocks, released, save, compare, legacy, laterIdLast }: Setting, depth: number): Found {
  const all = clocks.map((_, at) => at);
  const steps: Step[] = [
    ...all.map((at) => ({ kind: "save" as const, at })),
    ...released.map((at) => ({ kind: "upgrade" as const, at })),
    ...all.flatMap((from) => all.filter((to) => to !== from).map((to) => ({ kind: "import" as const, from, to }))),
  ];
  const versions: Version[] = [];
  const path: string[] = [];
  const found: Found = {
    histories: 0,
    wrong: Object.fromEntries(WRONGS.map((name) => [name, { count: 0, shortest: "" }])) as Found["wrong"],
  };
  const lengths = Object.fromEntries(WRONGS.map((name) => [name, Infinity])) as Record<Wrong, number>;
  const note = (name: Wrong) => {
    found.wrong[name].count += 1;
    if (path.length >= lengths[name]) return;
    lengths[name] = path.length;
    found.wrong[name].shortest = path.join("，");
  };
  const byTime = (left: number, right: number) =>
    versions[left]!.at - versions[right]!.at || (laterIdLast ? left - right : right - left);

  function saved(state: Computer, at: number): Computer {
    const now = path.length + clocks[at]!;
    const times = state.order.map((id) => versions[id]!.at);
    const floor =
      state.released || save === "now" || times.length === 0
        ? -Infinity
        : save === "after the last"
          ? times.at(-1)! + 1
          : Math.max(...times) + 1;
    const id = versions.length;
    const over = state.shown < 0 ? 0 : versions[state.shown]!.over | (1 << state.shown);
    versions.push({ id, at: Math.max(now, floor), over, released: state.released });
    return { ...state, order: [...state.order, id], shown: id };
  }

  /** As the release has it: numbers by time once two collide, and the file's page if the last one came with it. */
  function takenByReleased(here: Computer, file: Computer): Computer {
    const added = file.order.filter((id) => !here.order.includes(id));
    if (added.length === 0) return here;
    const numbered = [
      ...here.order.map((id, i) => ({ id, i })),
      ...added.map((id) => ({ id, i: file.order.indexOf(id) })),
    ];
    const collides = new Set(numbered.map(({ i }) => i)).size < numbered.length;
    const order = numbered.sort((a, b) => (collides ? byTime(a.id, b.id) : a.i - b.i)).map(({ id }) => id);
    const [before, last] = [order.at(-2), order.at(-1)];
    // The order of two texts of one time cannot be told: a question, and nothing is taken.
    if (collides && versions[before!]!.at === versions[last!]!.at) return here;
    return { ...here, order, shown: added.includes(last!) ? file.shown : here.shown };
  }

  function takenByProposal(here: Computer, file: Computer): Computer {
    const added = file.order.filter((id) => !here.order.includes(id));
    if (added.length === 0) return here;
    const [mine, theirs] = [here.order.at(-1), file.order.at(-1)!];
    const holds = here.order.every((id) => file.order.includes(id));
    const latest = (order: readonly number[]) => {
      const time = Math.max(...order.map((id) => versions[id]!.at));
      return time + Number(versions[order.at(-1)!]!.at < time);
    };
    const further = compare === "history" && mine !== undefined ? latest(here.order) - latest(file.order) : 0;
    const takes = mine === undefined || holds || (further || byTime(mine, theirs)) < 0;
    const current = takes ? theirs : mine;
    const others = [...here.order, ...added].filter((id) => id !== current).sort(byTime);
    return { ...here, order: [...others, current], shown: takes && added.includes(theirs) ? file.shown : here.shown };
  }

  function judge(state: readonly Computer[], at: number): void {
    const one = state[at]!;
    if (one.released || one.shown < 0) return;
    const later = one.order.filter((id) => has(versions[id]!.over, one.shown));
    if (later.length > 0) note("overwritten text shown again");
    if (later.some((id) => !versions[id]!.released)) note("text saved by the proposal lost");
    for (const other of state) {
      if (other === one || other.released || other.shown === one.shown || other.order.length !== one.order.length)
        continue;
      if (one.order.every((id) => other.order.includes(id))) note("one history, two texts");
    }
  }

  function walk(state: readonly Computer[]): void {
    if (path.length === depth) {
      found.histories += 1;
      return;
    }
    for (const step of steps) {
      const held = versions.length;
      const at = step.from !== undefined ? step.to : step.at;
      const here = state[at]!;
      path.push(
        step.kind === "import"
          ? `${NAMES[step.from]}→${NAMES[at]}`
          : `${NAMES[at]} ${step.kind === "save" ? "存" : "升級"}`,
      );
      let next: Computer = here;
      if (step.kind === "save") next = saved(here, at);
      else if (step.kind === "upgrade") next = { ...here, released: false };
      else if (step.kind === "import")
        next = here.released ? takenByReleased(here, state[step.from]!) : takenByProposal(here, state[step.from]!);
      // A step that says nothing leaves a shorter history, which is walked as such.
      if (next !== here && !(step.kind === "upgrade" && !here.released)) {
        const after = state.map((old, index) => (index === at ? next : old));
        if (step.kind === "import") judge(after, at);
        walk(after);
      }
      versions.length = held;
      path.pop();
    }
  }
  if (legacy) versions.push({ id: 0, at: 50, over: 0, released: true }, { id: 1, at: -50, over: 1, released: true });
  walk(
    all.map((at) => {
      const order = legacy ? ([[0, 1], [0]][at] ?? []) : [];
      return { released: released.includes(at), order, shown: order.at(-1) ?? -1 };
    }),
  );
  return found;
}
