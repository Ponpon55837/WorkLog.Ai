/**
 * The first version code (64963b115) in every short history of an upgrade. All computers start with one row in 1.7 and
 * upgrade at a time of their own; a file of a computer still at 1.7 gets its codes from what its row says, as
 * `fileContents` gives them.
 *
 * The reference answer is the set of edits a copy was made knowing. A state set and unset again is nobody's edit. An
 * edit and its being taken back, both unseen, are none either: nothing of them is left to choose.
 */
export interface Rules {
  /** Two copies that say the same: `union` keeps every code, `drop` lets the ones the file lacks go (64963b115). */
  alike: "union" | "drop";
  /** `one of them`: first codes only join for one content, so a copy with one of them needs no other. */
  covers: "every code" | "one of them";
  /**
   * When an uncounted copy may be one changed back. `file later`: only the file's, of any table (64963b115). `either
   * later`: the one here too, and only of a row whose code has no time.
   */
  wentBack: "never" | "file later" | "either later";
  /** Whether an answer gives the row the later of the two times, beside its +1. */
  answerDates: boolean;
}
/** `timed`: the code is also made from the time (Evidence, links, Knowledge); a Session and a page have none in it. */
export type Kind = "timed" | "untimed";
export const WRONGS = ["edit lost", "asked untruly"] as const;
export type Wrong = (typeof WRONGS)[number];
export type Tally = Record<Wrong, { count: number; shortest: string }> & { steps: number; asked: number };

interface Row {
  text: number;
  knows: number;
  /** The first codes and the counted changes of the row; no codes while the computer is at 1.7. */
  codes: readonly number[];
  counts: readonly number[];
  at: number;
  /** When it last said this again, for the code of a `timed` row. */
  touched: number;
  upgraded: boolean;
}
type Alone = "edit" | "back" | "touch" | "upgrade";
type Step = { kind: Alone; at: number } | { kind: "import" | "swap"; from: number; to: number };

const NAMES = "ABC";
const SPELLED = { edit: "修改", back: "改回原文", touch: "作廢再恢復", upgrade: "升級" };
const spell = (step: Step) =>
  "at" in step
    ? `${NAMES[step.at]} ${SPELLED[step.kind]}`
    : `${NAMES[step.from]}${step.kind === "import" ? "→" : "⇄"}${NAMES[step.to]}`;

function stepsOf(computers: number, kind: Kind): Step[] {
  const all = Array.from({ length: computers }, (_, at) => at);
  const pairs = all.flatMap((from) => all.filter((to) => to !== from).map((to) => ({ from, to })));
  return [
    ...(["edit", "upgrade", kind === "timed" ? "touch" : "back"] as const).flatMap((name) =>
      all.map((at) => ({ kind: name, at })),
    ),
    ...pairs.map((pair) => ({ kind: "import" as const, ...pair })),
    ...pairs.filter(({ from, to }) => from < to).map((pair) => ({ kind: "swap" as const, ...pair })),
  ];
}

export function walkFirstCodes(rules: Rules, kind: Kind, computers: number, depth: number): Tally {
  const steps = stepsOf(computers, kind);
  const path: string[] = [];
  /** The edits each taking back undoes. */
  const undone = new Map<number, number>();
  /** The edits made after an upgrade, which a vector counts. */
  let counted = 0;
  const tally: Tally = {
    steps: 0,
    asked: 0,
    "edit lost": { count: 0, shortest: "" },
    "asked untruly": { count: 0, shortest: "" },
  };
  let length: Record<Wrong, number> = { "edit lost": Infinity, "asked untruly": Infinity };
  const note = (wrong: Wrong) => {
    tally[wrong].count += 1;
    if (path.length >= length[wrong]) return;
    length = { ...length, [wrong]: path.length };
    tally[wrong].shortest = path.join("，");
  };

  /** The edits `row` was made knowing and `other` was not. */
  function unseen(row: Row, other: Row): number {
    let missing = row.knows & ~other.knows;
    for (const [back, edits] of undone) {
      if (missing & (1 << back) && !(edits & other.knows)) missing &= ~((1 << back) | edits);
    }
    return missing;
  }
  const codesOf = (row: Row) =>
    row.upgraded ? row.codes : [kind === "timed" ? row.text * 100 + row.touched : row.text];
  function covers(left: Row, right: Row): boolean {
    const [mine, theirs] = [codesOf(left), codesOf(right)];
    const known = theirs.filter((code) => mine.includes(code)).length;
    return (
      right.counts.every((count, at) => count <= left.counts[at]!) &&
      (rules.covers === "one of them" ? known > 0 : known === theirs.length)
    );
  }
  const joined = (here: Row, file: Row): Pick<Row, "codes" | "counts" | "knows"> => ({
    codes: [...new Set([...codesOf(here), ...codesOf(file)])],
    counts: here.counts.map((count, at) => Math.max(count, file.counts[at]!)),
    knows: here.knows | file.knows,
  });
  const onlyFirst = (row: Row) => row.counts.every((count) => count === 0);

  /** What the row at `to` may become: two rows where a person is asked. */
  function taken(here: Row, file: Row, to: number): Row[] {
    const [newer, older] = [covers(file, here), covers(here, file)];
    if (here.text === file.text) {
      const both = joined(here, file);
      const theirs = codesOf(file);
      const drops = rules.alike === "drop" && !older;
      const codes = drops ? both.codes.filter((code) => theirs.includes(code)) : both.codes;
      return [{ ...here, ...both, codes, at: Math.max(here.at, file.at) }];
    }
    /** Whether `one` is uncounted, dated later, and says what `other` once knew beside another text. */
    const returned = (one: Row, other: Row) => onlyFirst(one) && codesOf(other).length > 1 && one.at > other.at;
    const back =
      rules.wentBack === "either later"
        ? kind === "untimed" && ((older && returned(file, here)) || (newer && returned(here, file)))
        : rules.wentBack === "file later" && older && returned(file, here);
    if (!back && older !== newer) {
      if (older) {
        if (unseen(file, here)) note("edit lost");
        return [here];
      }
      if (unseen(here, file)) note("edit lost");
      return [{ ...file, codes: codesOf(file), upgraded: true }];
    }
    tally.asked += 1;
    // One copy was made knowing the other, and only counted edits lie between them.
    const [theirs, mine] = [unseen(file, here), unseen(here, file)];
    if (!(theirs && mine) && !((theirs | mine) & ~counted)) note("asked untruly");
    const answered = joined(here, file);
    const counts = answered.counts.map((count, at) => (at === to ? count + 1 : count));
    const dated = rules.answerDates ? Math.max(here.at, file.at) : undefined;
    return [
      { ...here, ...answered, counts, at: dated ?? here.at },
      { ...here, ...answered, counts, text: file.text, at: dated ?? file.at },
    ];
  }

  function after(state: readonly Row[], step: Step, edit: number): Row[][] {
    const put = (at: number, row: Row) => state.map((old, index) => (index === at ? row : old));
    if (!("at" in step)) {
      const [from, to] = [state[step.from]!, state[step.to]!];
      if (!to.upgraded || (step.kind === "swap" && !from.upgraded)) return [];
      const there = taken(to, from, step.to);
      if (step.kind === "import") return there.map((row) => put(step.to, row));
      return taken(from, to, step.from).flatMap((one) =>
        there.map((other) => state.map((old, index) => (index === step.from ? one : index === step.to ? other : old))),
      );
    }
    const row = state[step.at]!;
    if (step.kind === "upgrade") {
      return row.upgraded ? [] : [put(step.at, { ...row, codes: codesOf(row), upgraded: true })];
    }
    // What 1.7 did leaves no count, which is what the codes are for.
    if (step.kind !== "edit" && row.upgraded) return [];
    if (step.kind === "touch") return [put(step.at, { ...row, touched: edit, at: edit })];
    if (step.kind === "back" && row.text === 0) return [];
    if (step.kind === "back") undone.set(edit, row.knows & ~1);
    const counts = row.upgraded ? row.counts.map((count, at) => (at === step.at ? count + 1 : count)) : row.counts;
    if (row.upgraded) counted |= 1 << edit;
    const text = step.kind === "back" ? 0 : edit;
    return [put(step.at, { ...row, text, counts, knows: row.knows | (1 << edit), at: edit, touched: 0 })];
  }

  function walk(state: readonly Row[]): void {
    if (path.length === depth) return;
    for (const step of steps) {
      path.push(spell(step));
      for (const next of after(state, step, path.length)) {
        tally.steps += 1;
        walk(next);
      }
      undone.delete(path.length);
      counted &= ~(1 << path.length);
      path.pop();
    }
  }
  walk(
    Array.from({ length: computers }, () => ({
      text: 0,
      knows: 1,
      codes: [],
      counts: Array.from({ length: computers }, () => 0),
      at: 0,
      touched: 0,
      upgraded: false,
    })),
  );
  return tally;
}
