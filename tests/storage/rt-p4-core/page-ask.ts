/**
 * "Ask where time went back" (0792dc806, section 1), in every short history. A version is a text saved over the text its
 * page showed. All computers may start at 1.7, and the clock of the first may go back. A save of 1.7 is dated by
 * the clock alone; its import (1.7.36, `orderPageVersions`, `planKnowledgePage`) numbers colliding versions by time and
 * keeps the page's text where the last one did not come with the file: the text shown is then not always the last version.
 *
 * The truth is what each save had read (`over`). No rule here reads it.
 */
export interface AskSetting {
  computers: number;
  /** How many steps all computers take at 1.7 before they are upgraded, and how many after that. */
  steps: readonly [released: number, upgraded: number];
  /** What "the current version" of a page is: the one with the largest number, or the one whose text it shows. */
  current: "last number" | "shown";
  /**
   * `held`: a history that holds the other wins, as decided. `not one gone past`: unless it shows a version that the
   * other has too and shows no more; then it is a question.
   */
  contains: "held" | "not one gone past";
  /** Which of two versions of one time has the greater ID. */
  laterIdLast: boolean;
}
export const FINDS = [
  /** A text saved over by one of the versions there is chosen, though the computer or the file showed a right one. */
  "held: a right text is lost",
  "both in order: a right text is lost",
  /** The same where neither side showed a right text any more: 1.7 had lost it before. */
  "wrong on both sides before",
  /** Asked though every version is dated after all that it was saved over. */
  "asked, no time went back",
  "asked",
  "one history, two texts",
] as const;
export type Find = (typeof FINDS)[number];
export type Finds = Record<Find, { count: number; shortest: string; steps: number }>;

interface Version {
  at: number;
  /** The versions read before it was saved: bits. */
  over: number;
}
interface Computer {
  released: boolean;
  clock: number;
  order: readonly number[];
  shown: number;
}
type Step = { kind: "save" | "back"; at: number; from?: undefined } | { kind: "import"; from: number; at: number };

const NAMES = "ABCD";
const WORDS = { save: "存", back: "時鐘倒退" };
const has = (set: number, id: number) => (set & (1 << id)) !== 0;

export function walkPageAsk({ computers, steps: [before, after], current, contains, laterIdLast }: AskSetting): Finds {
  const all = Array.from({ length: computers }, (_, at) => at);
  const steps: Step[] = [
    ...all.map((at) => ({ kind: "save" as const, at })),
    { kind: "back", at: 0 },
    ...all.flatMap((from) => all.filter((at) => at !== from).map((at) => ({ kind: "import" as const, from, at }))),
  ];
  const versions: Version[] = [];
  const path: string[] = [];
  const finds = Object.fromEntries(
    FINDS.map((name) => [name, { count: 0, shortest: "", steps: Infinity }]),
  ) as unknown as Finds;
  const note = (name: Find) => {
    const found = finds[name];
    found.count += 1;
    if (path.length < found.steps) Object.assign(found, { steps: path.length, shortest: path.join("，") });
  };
  const byTime = (left: number, right: number) =>
    versions[left]!.at - versions[right]!.at || (laterIdLast ? left - right : right - left);
  const lastOf = (order: readonly number[]) => [...order].sort(byTime).at(-1)!;
  const currentOf = (page: Computer) => (current === "shown" ? page.shown : page.order.at(-1)!);
  const inOrder = (page: Computer) => currentOf(page) === lastOf(page.order);
  const savedOver = (order: readonly number[], id: number) => order.some((other) => has(versions[other]!.over, id));

  function saved(page: Computer, order: readonly number[], over: number): Computer {
    const latest = Math.max(-Infinity, ...order.map((id) => versions[id]!.at));
    const now = path.length + page.clock;
    versions.push({ at: page.released ? now : Math.max(now, latest + 1), over });
    const id = versions.length - 1;
    return { ...page, order: [...order, id], shown: id };
  }
  const readOf = ({ shown }: Computer) => (shown < 0 ? 0 : versions[shown]!.over | (1 << shown));

  function takenByReleased(here: Computer, file: Computer): Computer {
    const added = file.order.filter((id) => !here.order.includes(id));
    if (added.length === 0) return here;
    const numbered = [here.order, file.order].flatMap((order, side) =>
      order.flatMap((id, number) => (side === 0 || added.includes(id) ? [{ id, number }] : [])),
    );
    const collides = new Set(numbered.map(({ number }) => number)).size < numbered.length;
    const order = numbered.sort((a, b) => (collides ? byTime(a.id, b.id) : a.number - b.number)).map(({ id }) => id);
    const [before, last] = [order.at(-2), order.at(-1)!];
    if (collides && before !== undefined && versions[before]!.at === versions[last]!.at) return here;
    return { ...here, order, shown: added.includes(last) ? file.shown : here.shown };
  }

  function ask(here: Computer, file: Computer): Computer {
    const union = [...here.order, ...file.order.filter((id) => !here.order.includes(id))];
    note("asked");
    const wentBack = union.some((id) =>
      union.some((other) => has(versions[id]!.over, other) && byTime(id, other) <= 0),
    );
    if (!wentBack) note("asked, no time went back");
    // The answer is a version of its own over all that both had.
    return saved(here, union.sort(byTime), readOf(here) | readOf(file));
  }

  function taken(here: Computer, file: Computer): Computer {
    const more = file.order.some((id) => !here.order.includes(id));
    const less = here.order.some((id) => !file.order.includes(id));
    if (!more && !less) return here.shown === file.shown ? here : ask(here, file);
    const settle = (next: Computer, kind: Find): Computer => {
      if (!savedOver(next.order, next.shown)) return next;
      const right = [here, file].some(({ shown }) => shown >= 0 && !savedOver(next.order, shown));
      note(right ? kind : "wrong on both sides before");
      return next;
    };
    if (!more || !less) {
      const [large, small] = more ? [file, here] : [here, file];
      const past = small.shown >= 0 && large.shown !== small.shown && small.order.includes(large.shown);
      if (contains === "not one gone past" && past) return ask(here, file);
      return settle(more ? { ...here, order: file.order, shown: file.shown } : here, FINDS[0]);
    }
    if (!inOrder(here) || !inOrder(file)) return ask(here, file);
    const order = [...new Set([...here.order, ...file.order])].sort(byTime);
    return settle({ ...here, order, shown: order.at(-1)! }, FINDS[1]);
  }

  function walk(state: readonly Computer[]): void {
    if (path.length === before + after) return;
    if (path.length === before && state[0]!.released) {
      path[before - 1] += "，全部升級";
      walk(state.map((page) => ({ ...page, released: false })));
      return;
    }
    for (const step of steps) {
      const [held, page] = [versions.length, state[step.at]!];
      path.push(
        step.from !== undefined ? `${NAMES[step.from]}→${NAMES[step.at]}` : `${NAMES[step.at]} ${WORDS[step.kind]}`,
      );
      let next = page;
      if (step.kind === "save") next = saved(page, page.order, readOf(page));
      else if (step.kind === "back") next = page.clock < -50 ? page : { ...page, clock: page.clock - 100 };
      else if (step.from !== undefined) {
        const file = state[step.from]!;
        if (file.order.length > 0) next = page.released ? takenByReleased(page, file) : taken(page, file);
      }
      if (next !== page) {
        const then = state.map((old, at) => (at === step.at ? next : old));
        if (step.kind === "import" && !next.released)
          for (const other of then)
            if (
              !other.released &&
              other.shown !== next.shown &&
              other.order.length === next.order.length &&
              other.order.every((id) => next.order.includes(id))
            )
              note("one history, two texts");
        walk(then);
      }
      versions.length = held;
      path.pop();
    }
  }
  walk(all.map(() => ({ released: before > 0, clock: 0, order: [], shown: -1 })));
  return finds;
}
