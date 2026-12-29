/**
 * The rules decided after `first-codes.ts` (df4423d34): the first code of every table has the time in it, and no time is
 * compared any more. Each computer starts at 1.7 with one row. At 1.7 it may edit it, change it back, write something
 * beside it (Evidence, a link: the time moves, the words stay) and take the file of another at 1.7, the later one whole.
 *
 * The reference answer is the set of edits a copy was made knowing, which no rule here reads.
 */
export interface TimeRules {
  /** `content`: the words alone, with the guess by dates of 64963b115. `content and time`: as decided. */
  code: "content" | "content and time";
  /**
   * What makes the first codes the other lacks say nothing. `none`: they always count. `a first code`: one that both
   * have, as decided. `any code`: a counted author that both have too.
   */
  settledBy: "none" | "a first code" | "any code";
  /**
   * A person hides words of the row at 1.8: its first codes go, and no copy that says the hidden text takes one in, by
   * an answer either.
   */
  hides: boolean;
}
export interface Found {
  count: number;
  shortest: string;
}
export interface TimeTally {
  imports: number;
  asked: number;
  /** An edit went and nobody was asked. */
  lost: Found;
  /** Asked, though one copy was made knowing all of the other. */
  needless: Found;
  /** As `needless`, where no computer is at 1.7 any more and the two rows were one, time included, before that. */
  needlessSynced: Found;
  /** The same file once more asks, or writes. */
  again: Found;
  /** `again`, though the file has the words hidden. */
  againHidden: Found;
  /** `needless`, where the words are hidden in the file: the one question that hiding them costs, or more. */
  needlessHidden: Found;
  /** `needless`, where they are hidden in both copies. */
  needlessBothHidden: Found;
}
interface Row {
  text: number;
  at: number;
  knows: number;
  /** Undefined at 1.7. */
  codes: readonly string[] | undefined;
  counts: readonly number[];
  hidden: boolean;
}
type Lone = "edit" | "back" | "beside" | "upgrade" | "hide";

const NAMES = "ABC";
const SPELLED: Record<Lone, string> = {
  edit: "修改",
  back: "改回原文",
  beside: "加證據",
  upgrade: "升級",
  hide: "隱藏文字",
};

export function walkFirstCodeTimes(rules: TimeRules, computers: number, depth: number): TimeTally {
  const all = Array.from({ length: computers }, (_, at) => at);
  const lone: Lone[] = ["edit", "upgrade", "back", "beside", ...(rules.hides ? (["hide"] as const) : [])];
  const path: string[] = [];
  const undone = new Map<number, number>();
  const none = (): Found => ({ count: 0, shortest: "" });
  const tally: TimeTally = {
    imports: 0,
    asked: 0,
    lost: none(),
    needless: none(),
    needlessSynced: none(),
    again: none(),
    againHidden: none(),
    needlessHidden: none(),
    needlessBothHidden: none(),
  };
  const lengths = new Map<Found, number>();
  const note = (found: Found) => {
    found.count += 1;
    if (path.length >= (lengths.get(found) ?? Infinity)) return;
    lengths.set(found, path.length);
    found.shortest = path.join("，");
  };

  const firstCode = ({ text, at }: Row) => (rules.code === "content" ? `${text}` : `${text}@${at}`);
  const codesOf = (row: Row) => row.codes ?? [firstCode(row)];

  /** The edits `row` has and `other` never saw; one taken back again, both unseen, leaves nothing to choose. */
  function unseen(row: Row, other: Row): number {
    let missing = row.knows & ~other.knows;
    for (const [back, edits] of undone)
      if (missing & (1 << back) && !(edits & other.knows)) missing &= ~((1 << back) | edits);
    return missing;
  }
  function covers(left: Row, right: Row): boolean {
    if (right.counts.some((count, at) => count > left.counts[at]!)) return false;
    const mine = codesOf(left);
    const theirs = codesOf(right);
    const shares = theirs.some((code) => mine.includes(code));
    if (rules.settledBy !== "none" && shares) return true;
    if (rules.settledBy === "any code" && right.counts.some((count, at) => count > 0 && left.counts[at]! > 0))
      return true;
    return theirs.every((code) => mine.includes(code));
  }
  function join(here: Row, file: Row): Row {
    const codes = [...new Set([...codesOf(here), ...codesOf(file)])].sort();
    return {
      ...here,
      codes,
      counts: here.counts.map((count, at) => Math.max(count, file.counts[at]!)),
      knows: here.knows | file.knows,
      at: Math.max(here.at, file.at),
    };
  }
  const said = (row: Row, text: number, hidden: boolean): Row => ({
    ...row,
    text,
    hidden,
    codes: hidden ? [] : row.codes,
  });
  const uncounted = (row: Row) => row.counts.every((count) => count === 0);

  type Outcome = { rows: Row[]; asked: boolean; kept: boolean };
  function merge(here: Row, file: Row, to: number): Outcome {
    if (here.text === file.text) {
      const joined = said(join(here, file), here.text, here.hidden);
      // 64963b115: a first code of this side alone goes where the file tells of a change unknown here.
      const theirs = codesOf(file);
      const drops = rules.code === "content" && !covers(here, file);
      return {
        rows: [drops ? { ...joined, codes: joined.codes!.filter((code) => theirs.includes(code)) } : joined],
        asked: false,
        kept: false,
      };
    }
    const [newer, older] = [covers(file, here), covers(here, file)];
    const back = rules.code === "content" && older && uncounted(file) && codesOf(here).length > 1 && file.at > here.at;
    if (older && !newer && !back) return { rows: [here], asked: false, kept: true };
    const joined = said(join(here, file), here.text, here.hidden);
    const theirs = said(join(here, file), file.text, file.hidden);
    if (newer && !older) return { rows: [{ ...theirs, at: file.at }], asked: false, kept: false };
    const counts = joined.counts.map((count, at) => (at === to ? count + 1 : count));
    // 64963b115 left each copy its own time.
    const [mine, its] = rules.code === "content" ? [here.at, file.at] : [joined.at, joined.at];
    return {
      rows: [
        { ...joined, counts, at: mine },
        { ...theirs, counts, at: its },
      ],
      asked: true,
      kept: false,
    };
  }

  function taken(here: Row, file: Row, to: number, synced: boolean): Row[] {
    tally.imports += 1;
    const { rows, asked, kept } = merge(here, file, to);
    if (asked) {
      tally.asked += 1;
      if (!unseen(file, here) || !unseen(here, file)) {
        note(tally.needless);
        if (synced) note(tally.needlessSynced);
        if (file.hidden) note(tally.needlessHidden);
        if (file.hidden && here.hidden) note(tally.needlessBothHidden);
      }
    } else if (here.text !== file.text && (kept ? unseen(file, here) : unseen(here, file))) note(tally.lost);
    for (const row of rows) {
      const more = merge(row, file, to);
      const same = JSON.stringify([more.rows[0]!.codes, more.rows[0]!.counts, more.rows[0]!.text]);
      if (more.asked || same !== JSON.stringify([row.codes, row.counts, row.text])) {
        note(tally.again);
        if (file.hidden) note(tally.againHidden);
      }
    }
    return rows;
  }

  function lonely(row: Row, kind: Lone, at: number, edit: number): Row | undefined {
    if (kind === "upgrade") return row.codes ? undefined : { ...row, codes: codesOf(row) };
    if (kind === "hide" ? !row.codes : kind !== "edit" && row.codes) return undefined;
    if (kind === "beside") return { ...row, at: edit };
    if (kind === "back") {
      if (row.text === 0) return undefined;
      undone.set(edit, row.knows & ~1);
    }
    return {
      text: kind === "back" ? 0 : edit,
      at: edit,
      knows: row.knows | (1 << edit),
      codes: kind === "hide" ? [] : row.codes,
      counts: row.codes ? row.counts.map((count, author) => (author === at ? count + 1 : count)) : row.counts,
      hidden: row.hidden || kind === "hide",
    };
  }

  function walk(state: readonly Row[], synced: boolean): void {
    if (path.length === depth) return;
    const edit = path.length + 1;
    const put = (at: number, row: Row) => state.map((old, index) => (index === at ? row : old));
    for (const at of all)
      for (const kind of lone) {
        const next = lonely(state[at]!, kind, at, edit);
        if (next) {
          path.push(`${NAMES[at]} ${SPELLED[kind]}`);
          const rows = put(at, next);
          const first = kind === "upgrade" && state.every(({ codes }) => !codes);
          const one = rows.every(({ text, at: time }) => text === rows[0]!.text && time === rows[0]!.at);
          // At 1.7 the rows drift; from the first upgrade on, only what 1.7 still writes ends it.
          walk(rows, first ? one : synced && (kind === "upgrade" || Boolean(state[at]!.codes)));
          path.pop();
        }
        undone.delete(edit);
      }
    for (const from of all)
      for (const to of all) {
        if (from === to) continue;
        const [file, here] = [state[from]!, state[to]!];
        path.push(`${NAMES[from]}→${NAMES[to]}`);
        if (!here.codes) {
          // 1.7 refuses a file of 1.8, and lets the later copy win.
          if (!file.codes && file.at > here.at) walk(put(to, file), synced);
        } else {
          const upgraded = state.every(({ codes }) => codes);
          for (const next of taken(here, file, to, synced && upgraded)) walk(put(to, next), synced);
        }
        path.pop();
      }
  }
  const start: Row = { text: 0, at: 0, knows: 1, codes: undefined, counts: all.map(() => 0), hidden: false };
  walk(
    all.map(() => start),
    false,
  );
  return tally;
}
