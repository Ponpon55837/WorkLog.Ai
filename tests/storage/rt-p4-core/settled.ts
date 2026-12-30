/**
 * When may the first codes only one copy has be passed over? One row on three computers, some still at 1.7, some that
 * mask what they read, with answers. Nothing is taken from the product or from the backbone's model.
 *
 * The reference answer is the set of edits a copy was made knowing. An edit the other copy never saw is no loss where
 * the other saw the same words, unless the edit was made over one the other knows: A wrote X, B took it, A went back.
 */
export const RULES = [
  /** A first code in common: the other ones are not compared. As 7414706e. */
  "a first code",
  /** A first code or a counted author in common. */
  "a code or an author",
  /** As the last, but not where each copy has a first code that the other lacks. */
  "a code or an author, unless each has one alone",
  /** As the first, but not where each copy has a first code that the other lacks. */
  "a first code, unless each has one alone",
  /** First codes are compared like every other. */
  "nothing",
  /** Planted: first codes are never compared. */
  "everything",
  /** Planted: of two that each changed, the one that says what both began with gives way. */
  "each alone, and an undone change gives way",
] as const;
export type Rule = (typeof RULES)[number];

export interface Row {
  text: string;
  at: number;
  /** Bits of the edits. */
  knows: number;
  /** Undefined at 1.7. */
  codes: readonly string[] | undefined;
  counts: readonly number[];
  hidden: boolean;
}
const LONE = ["edit", "same", "back", "beside", "secret", "hide", "upgrade"] as const;
const HOW = ["", "留本機", "取檔案", "只新增"] as const;
type Kind = (typeof LONE)[number];
export type Letter = { at: number; kind: Kind } | { from: number; to: number; how: (typeof HOW)[number] };
export interface Start {
  /** Computers at 1.7, as "AB". */
  old: string;
  /** B differed before the upgrade. */
  apart: boolean;
  /** C masks the secret words it reads. */
  masks: boolean;
}
export interface Tally {
  histories: number;
  imports: number;
  asked: number;
  /** Asked though one copy was made knowing all of the other. */
  needless: number;
  lost: number;
  /** Replaced or passed over, with a net change since the last edit both knew: what `first-codes.mjs` calls lost. */
  net: number;
  /** `lost` and not `net`. */
  lostOnly: number;
  /** As `lost`, for an edit or an answer of 1.8, whatever it says: the counts are there to tell of each. */
  counted: number;
  /** The answers of one side never come to rest. */
  unsettled: number;
  shortest: Partial<Record<"lost" | "net" | "lostOnly" | "counted" | "unsettled" | "needless", string>>;
}

const NAMES = "ABC";
const SAYS = {
  edit: "修改",
  same: "改成同一句",
  back: "改回原文",
  beside: "只動時間",
  secret: "寫入要遮的字",
  hide: "隱藏文字",
  upgrade: "升級",
};
export const spell = (l: Letter) =>
  "kind" in l ? `${NAMES[l.at]} ${SAYS[l.kind]}` : `${NAMES[l.from]}→${NAMES[l.to]}${l.how && `(${l.how})`}`;
export const spellStart = ({ old, apart, masks }: Start) =>
  `[1.7：${old || "無"}${apart ? "，B 升級前就不同" : ""}${masks ? "，C 會遮蔽" : ""}]`;
const codesOf = (row: Row) => row.codes ?? [`${row.text}@${row.at}`];

export class World {
  public made: Array<{ text: string; base: number; counted?: boolean }> = [{ text: "0", base: 0 }];
  public rows: Row[];
  declare private readonly rule: Rule;
  declare private readonly start: Start;
  declare private readonly tally: Tally;
  declare private readonly note: (kind: "lost" | "net" | "lostOnly" | "counted" | "needless") => void;
  public constructor(rule: Rule, start: Start, tally: Tally, note: World["note"]) {
    Object.assign(this, { rule, start, tally, note });
    const row = (text: string, at: number, knows: number, old: boolean): Row => ({
      text,
      at,
      knows,
      codes: old ? undefined : [`${text}@${at}`],
      counts: [0, 0, 0],
      hidden: false,
    });
    if (start.apart) this.made.push({ text: "old", base: 1 });
    this.rows = [0, 1, 2].map((i) =>
      start.apart && i === 1
        ? row("old", 1, 3, start.old.includes("B"))
        : row("0", 0, 1, start.old.includes(NAMES[i]!)),
    );
  }
  public copy(): World {
    const next = new World(this.rule, this.start, this.tally, this.note);
    next.made = [...this.made];
    next.rows = [...this.rows];
    return next;
  }
  /** Whether the letter was possible and did anything. */
  public step(letter: Letter): boolean {
    if ("from" in letter) return this.take(letter.from, letter.to, letter.how);
    const { at, kind } = letter;
    const row = this.rows[at]!;
    const [now, bit] = [this.made.length, 1 << this.made.length];
    if (kind === "upgrade") {
      if (row.codes) return false;
      this.rows[at] = { ...row, codes: codesOf(row) };
      return true;
    }
    if (kind === "beside") {
      if (row.codes) return false;
      this.made.push({ text: "", base: -1 });
      this.rows[at] = { ...row, at: now };
      return true;
    }
    if (kind === "hide" && !row.codes) return false;
    const text = { edit: `e${now}`, same: "same", back: "0", secret: `!${now}`, hide: `h${now}` }[kind];
    if (text === row.text || (kind === "secret" && this.start.masks && at === 2)) return false;
    this.made.push({ text, base: row.knows, counted: row.codes !== undefined });
    this.rows[at] = {
      text,
      at: now,
      knows: row.knows | bit,
      codes: kind === "hide" ? [] : row.codes,
      counts: row.codes ? row.counts.map((n, i) => n + Number(i === at)) : row.counts,
      hidden: row.hidden || kind === "hide",
    };
    return true;
  }
  /** The state the rules see. */
  public seen(): string {
    return JSON.stringify(this.rows.map(({ text, codes, counts }) => [text, codes, counts]));
  }
  private unseen(row: Row, other: Row): number {
    let missing = row.knows & ~other.knows;
    for (let e = 0; e < this.made.length; e += 1) {
      if (!(missing & (1 << e))) continue;
      const { text, base } = this.made[e]!;
      const known = this.made.some(
        (one, i) => other.knows & (1 << i) && one.text === text && !(base & ~one.base & ~(1 << i) & other.knows),
      );
      if (known) missing &= ~((1 << e) | (base & ~other.knows));
    }
    return missing;
  }
  /** `row` goes, or stays out, for `other`, and nobody is asked. */
  private passOver(row: Row, other: Row): void {
    if (this.unseen(row, other)) this.note("lost");
    const missing = row.knows & ~other.knows;
    if (this.made.some(({ counted }, e) => counted && missing & (1 << e))) this.note("counted");
    const start = this.made.filter((one, e) => one.base >= 0 && row.knows & other.knows & (1 << e)).at(-1);
    const net = missing !== 0 && start!.text !== row.text.replace(/^x/u, "!");
    if (net) this.note("net");
    else if (this.unseen(row, other)) this.note("lostOnly");
  }
  private covers(left: Row, right: Row): boolean {
    if (right.counts.some((n, i) => n > left.counts[i]!)) return false;
    const [mine, theirs] = [codesOf(left), codesOf(right)];
    const code = theirs.some((one) => mine.includes(one));
    const author = right.counts.some((n, i) => n > 0 && left.counts[i]! > 0);
    const each = theirs.some((one) => !mine.includes(one)) && mine.some((one) => !theirs.includes(one));
    const settled = {
      "a first code": code,
      "a code or an author": code || author,
      "a code or an author, unless each has one alone": (code || author) && !each,
      "a first code, unless each has one alone": code && !each,
      nothing: false,
      everything: true,
      "each alone, and an undone change gives way": code && !each,
    }[this.rule];
    return settled || theirs.every((one) => mine.includes(one));
  }
  private take(from: number, to: number, how: (typeof HOW)[number]): boolean {
    const [here, sent] = [this.rows[to]!, this.rows[from]!];
    const masked = this.start.masks && to === 2 && sent.text.startsWith("!");
    if (!here.codes) {
      if (sent.codes || sent.at <= here.at || how) return false;
      this.rows[to] = masked ? { ...sent, text: `x${sent.text.slice(1)}` } : sent;
      return true;
    }
    const file = masked ? { ...sent, text: `x${sent.text.slice(1)}`, codes: [] as readonly string[] } : sent;
    if (masked && file.counts.every((n) => n === 0)) file.codes = [`${file.text}@${file.at}`];
    this.tally.imports += 1;
    const was = this.seen();
    const join = (text: Row, plus: boolean): Row => {
      // An answer that keeps hidden words brings no code of the others; a copy that says the same brings its codes.
      const codes =
        plus && text === here && here.hidden ? here.codes! : [...new Set([...here.codes!, ...codesOf(file)])].sort();
      const counts = here.counts.map((n, i) => Math.max(n, file.counts[i]!) + Number(plus && i === to));
      // The counts tell of what 1.8 wrote. What 1.7 wrote is only told by its code, or by the answer to a question.
      const told = codesOf(file).every((code) => codes.includes(code)) || plus;
      const knows = this.made.reduce(
        // Whoever knows an edit knows what it was made knowing.
        (all, { counted, base }, e) => ((told || counted) && file.knows & (1 << e) ? all | (1 << e) | base : all),
        0,
      );
      return { ...text, codes, counts, knows: here.knows | knows, at: Math.max(here.at, file.at) };
    };
    if (here.text === file.text) {
      if (!masked) this.rows[to] = join(here, false);
      return was !== this.seen();
    }
    let [newer, older] = [this.covers(file, here), this.covers(here, file)];
    if (this.rule === "each alone, and an undone change gives way" && newer === older) {
      const both = codesOf(file).filter((code) => here.codes!.includes(code));
      const undone = (row: Row) => both.some((code) => code.startsWith(`${row.text}@`));
      [newer, older] = [undone(here), undone(file)];
    }
    if (older && !newer) {
      this.passOver(file, here);
      return false;
    }
    // Only listed as newer, whether it is masked or not.
    if (newer && !older && how === "只新增") return false;
    if (newer && !older && !masked) {
      this.passOver(here, file);
      this.rows[to] = { ...join(file, false), at: file.at };
      return true;
    }
    this.tally.asked += 1;
    if (!(newer && masked) && (!this.unseen(file, here) || !this.unseen(here, file))) this.note("needless");
    if (!how || how === "只新增") return false;
    // An answer is an edit, made knowing both.
    const answer = join(how === "留本機" ? here : file, true);
    this.rows[to] = { ...answer, knows: answer.knows | (1 << this.made.length) };
    this.made.push({ text: answer.text, base: answer.knows, counted: true });
    return true;
  }
}

function comesToRest(world: World, how: "留本機" | "取檔案"): boolean {
  const all = world.copy();
  for (const at of [0, 1, 2]) all.step({ at, kind: "upgrade" });
  for (let round = 0; round < 10; round += 1) {
    const was = all.seen();
    for (const to of [0, 1, 2]) for (const from of [0, 1, 2]) if (to !== from) all.step({ from, to, how });
    if (was === all.seen()) return true;
  }
  return false;
}

export const newTally = (): Tally => ({
  histories: 0,
  imports: 0,
  asked: 0,
  needless: 0,
  lost: 0,
  net: 0,
  lostOnly: 0,
  counted: 0,
  unsettled: 0,
  shortest: {},
});
function noter(tally: Tally, start: Start, path: readonly Letter[]) {
  const kept: Partial<Record<string, number>> = {};
  return (kind: "lost" | "net" | "lostOnly" | "counted" | "needless" | "unsettled") => {
    tally[kind] += 1;
    if (path.length >= (kept[kind] ?? (tally.shortest[kind] ? tally.shortest[kind].split("，").length : Infinity)))
      return;
    kept[kind] = path.length;
    tally.shortest[kind] = `${spellStart(start)} ${path.map(spell).join("，")}`;
  };
}
/** `"A same"`, `"A>B"`, `"A>B 取檔案"`. */
export const lettersOf = (told: readonly string[]): Letter[] =>
  told.map((one) => {
    const [place, how = ""] = one.split(" ") as [string, string?];
    const at = (name: string) => NAMES.indexOf(name);
    return (
      place[1] === ">" ? { from: at(place[0]!), to: at(place[2]!), how } : { at: at(place), kind: how }
    ) as Letter;
  });
/** One history. */
export function tellSettled(rule: Rule, start: Start, told: readonly string[] | readonly Letter[]): Tally {
  const tally = newTally();
  const path: Letter[] = [];
  const world = new World(rule, start, tally, noter(tally, start, path));
  for (const letter of typeof told[0] === "string" ? lettersOf(told as string[]) : (told as Letter[])) {
    path.push(letter);
    world.step(letter);
  }
  return tally;
}
const silent = () => {
  const tally = newTally();
  return { tally, note: () => {} };
};

/** Every history of `depth` letters; the computers that upgraded take any answer. */
export function walkSettled(rule: Rule, starts: readonly Start[], kinds: readonly string[], depth: number): Tally {
  const tally = newTally();
  for (const start of starts) {
    const path: Letter[] = [];
    const note = noter(tally, start, path);
    const letters: Letter[] = [
      ...[0, 1, 2].flatMap((at) => LONE.filter((kind) => kinds.includes(kind)).map((kind) => ({ at, kind }))),
      ...[0, 1, 2].flatMap((from) =>
        [0, 1, 2].flatMap((to) => (to === from ? [] : HOW.slice(0, 3).map((how) => ({ from, to, how })))),
      ),
    ];
    const go = (world: World) => {
      if (path.length === depth) {
        tally.histories += 1;
        return;
      }
      for (const letter of letters) {
        // The same as without an answer where nothing is asked.
        const next = world.copy();
        path.push(letter);
        if (next.step(letter)) go(next);
        path.pop();
      }
    };
    go(new World(rule, start, tally, note));
  }
  return tally;
}

export const drawStart = (r: (n: number) => number, masks?: boolean): Start => ({
  old: ["", "A", "A", "AB", "ABC"][r(5)]!,
  apart: r(4) === 0,
  masks: r(4) === 0 || masks === true,
});
export const drawLetter = (r: (n: number) => number): Letter =>
  r(2) === 0
    ? { at: r(3), kind: LONE[r(LONE.length)]! }
    : ((to) => ({ to, from: (to + 1 + r(2)) % 3, how: HOW[r(4)]! }))(r(3));

export function playSettled(rule: Rule, from: number, histories: number, length: number, masks?: boolean): Tally {
  const tally = newTally();
  for (let seed = from; seed < from + histories; seed += 1) {
    const r = randomOf(seed);
    const start = drawStart(r, masks);
    const path: Letter[] = [];
    const note = noter(tally, start, path);
    const world = new World(rule, start, tally, note);
    tally.histories += 1;
    for (let step = 0; step < length; step += 1) {
      const letter = drawLetter(r);
      path.push(letter);
      const before = tally.asked + tally.lost;
      if (!world.step(letter) && tally.asked + tally.lost === before) path.pop();
    }
    const quiet = silent();
    const end = world.copy();
    Object.assign(end, { tally: quiet.tally, note: quiet.note });
    if (!comesToRest(end, "留本機") || !comesToRest(end, "取檔案")) note("unsettled");
  }
  return tally;
}

export function randomOf(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return (n: number) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % n;
  };
}
