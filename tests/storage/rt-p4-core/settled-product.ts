/**
 * The histories of `settled.ts` played by the product beside the model: one Knowledge row, or the Session it is
 * recorded by, on three databases. After each letter both must have the same words, the same codes and the same
 * counts, and have asked at the same imports, so that what the model says of a million histories is said of the product.
 *
 * The product has no answer to a question yet; `answer` writes what the rule says one writes. A computer of 1.7 is a
 * database whose rows go out without counts and get their first ones, by the code of the upgrade, when it upgrades.
 */
import { joinVersions, type ProjectDataExport, type ProjectDataRow } from "../../../packages/core/src/index.js";
import { countedVersion, isFirstCode, withoutFirstCodes } from "../../../packages/core/src/version-vector.js";
import { firstVersion } from "../../../packages/storage/src/first-versions.js";
import { filePartsOf } from "../../../packages/storage/src/project-data-file-versions.js";
import { redactText } from "../../../packages/storage/src/secret-redaction.js";
import { dropFirstCodes } from "../../../packages/storage/src/row-versions.js";
import { newTally, World, type Letter, type Row, type Rule, type Start } from "./settled.js";
import { fileOf, first, row, twin, type Pc } from "./world.js";

type Table = "knowledge" | "sessions";
/** The words that change, the time of a change, and the row. */
const PLACE = {
  knowledge: { column: "body", time: "updated_at", where: "title = 'K 0'" },
  sessions: { column: "summary", time: "content_updated_at", where: "title = 'Title 0'" },
} as const;
const NAMES = "ABC";
const RULE: Rule = "a first code, unless each has one alone";
/** Words the rules of C mask and the older ones of A and B let stand: only a file for C spells them as they are. */
const SECRET = `ghp_${"D".repeat(36)}`;
const MARK = redactText(SECRET).value;
const SAYS: Readonly<Record<string, string>> = { "!": " UNMASKED", x: ` ${MARK}` };
const wordsOf = (text: string) => `Fictional ${text.replace(/^[!x]/u, "")}${SAYS[text[0]!] ?? ""}`;
const timeOf = (at: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, at)).toISOString();

export interface Outcome {
  imports: number;
  asked: number;
  /** Where the product and the model part, as the letters up to there. */
  parted?: string;
}

export class Replay {
  private readonly pcs: Pc[];
  private readonly id: string;
  private readonly start: string;
  public constructor(private readonly table: Table) {
    const made = first("A");
    this.pcs = [made, twin(made, "B"), twin(made, "C")];
    this.id = String(row(made, table, PLACE[table].where).id);
    this.start = this.read(0).vv;
  }
  private read(at: number): { text: string; vv: string; time: string } {
    const { column, time } = PLACE[this.table];
    const found = row(this.pcs[at]!, this.table, `id = '${this.id}'`);
    return { text: String(found[column]), vv: String(found.vv), time: String(found[time]) };
  }
  private write(at: number, text: string, time: string): void {
    const { column, time: timed } = PLACE[this.table];
    this.pcs[at]!.db.prepare(`UPDATE ${this.table} SET ${column} = ?, ${timed} = ? WHERE id = ?`).run(
      text,
      time,
      this.id,
    );
  }
  private count(at: number, vv: string): void {
    this.pcs[at]!.db.prepare(`UPDATE ${this.table} SET vv = ? WHERE id = ?`).run(vv, this.id);
  }
  /** The first count the upgrade gives the row as it is. */
  private countFirst(at: number): void {
    const file = fileOf(this.pcs[at]!);
    for (const each of file.tables[this.table] as ProjectDataRow[]) delete each.vv;
    this.count(at, String(this.firstOf(file)));
  }
  private firstOf(file: ProjectDataExport): string {
    const sent = (file.tables[this.table] as ProjectDataRow[]).find(({ id }) => id === this.id)!;
    const parts = this.table === "sessions" ? filePartsOf(file.tables as never)(sent) : undefined;
    return firstVersion(this.table, sent, parts);
  }
  private authorOf(at: number): string {
    return String(row(this.pcs[at]!, "change_revisions").author);
  }

  public play(start: Start, letters: readonly Letter[], look?: (model: World) => void): Outcome {
    const tally = newTally();
    const model = new World(RULE, start, tally, () => {});
    model.rows.forEach(({ text, at }, i) => {
      this.count(i, this.start);
      this.write(i, wordsOf(text), timeOf(at));
      this.countFirst(i);
    });
    const outcome: Outcome = { imports: 0, asked: 0 };
    for (const [n, letter] of letters.entries()) {
      const was = model.rows.map((one) => one);
      const [asked, now] = [tally.asked, model.made.length];
      const moved = model.step(letter);
      const told = tally.asked > asked;
      const product = this.step(letter, was, model.rows, now, moved, told, start.masks);
      if (product !== undefined) outcome.imports += 1;
      outcome.asked += Number(told);
      look?.(model);
      const parted =
        product !== undefined && product !== told
          ? `asked ${String(product)}, model ${String(told)}`
          : this.differs(model);
      if (parted) return { ...outcome, parted: `${n + 1}: ${parted}` };
    }
    return outcome;
  }

  /** Whether the import asked; undefined for what is no import of this version. */
  private step(
    letter: Letter,
    was: readonly Row[],
    rows: readonly Row[],
    now: number,
    moved: boolean,
    told: boolean,
    masks: boolean,
  ) {
    if ("kind" in letter) {
      const { at, kind } = letter;
      if (!moved) return undefined;
      if (kind === "upgrade") this.countFirst(at);
      else if (kind === "beside") this.write(at, this.read(at).text, timeOf(now));
      else {
        this.write(at, wordsOf(rows[at]!.text), timeOf(now));
        if (kind === "hide") dropFirstCodes(this.pcs[at]!.db, this.table, { id: this.id });
      }
      return undefined;
    }
    const { from, to, how } = letter;
    if (!was[to]!.codes) {
      // 1.7 takes the later copy whatever it says.
      if (moved) this.write(to, wordsOf(rows[to]!.text), this.read(from).time);
      return undefined;
    }
    const file = fileOf(this.pcs[from]!);
    const { column } = PLACE[this.table];
    for (const rowsOf of Object.values(file.tables))
      for (const each of rowsOf as ProjectDataRow[]) if (!was[from]!.codes) delete each.vv;
    const sent = (file.tables[this.table] as ProjectDataRow[]).find(({ id }) => id === this.id)!;
    const masked = masks && to === 2 && was[from]!.text.startsWith("!");
    if (masked) sent[column] = String(sent[column]).replace("UNMASKED", SECRET);
    const result = this.pcs[to]!.store.importProjectData({
      bundle: file,
      strategy: how === "只新增" ? "merge" : "newer-wins",
    });
    const mine = result.conflictDetails.filter(({ table }) => table === this.table);
    const asked = mine.some(({ category }) => category !== "newer_content");
    if (asked && told && (how === "留本機" || how === "取檔案"))
      this.answer(to, file, sent, how, was[to]!, now, masked);
    return asked;
  }

  /** The words of one side, the counts of both and one more made here; hidden words leave no code behind. */
  private answer(
    to: number,
    file: ProjectDataExport,
    sent: ProjectDataRow,
    how: string,
    here: Row,
    now: number,
    masked: boolean,
  ): void {
    const { column } = PLACE[this.table];
    if (masked) sent[column] = String(sent[column]).replace(SECRET, MARK);
    const counted = typeof sent.vv === "string" ? sent.vv : undefined;
    let theirs = (counted && masked ? withoutFirstCodes(counted) : counted) ?? this.firstOf(file);
    const stored = this.read(to).vv;
    if (how === "取檔案") this.write(to, String(sent[column]), timeOf(now));
    else if (here.hidden) theirs = withoutFirstCodes(theirs) ?? "";
    this.count(to, countedVersion(joinVersions(stored, theirs), this.authorOf(to)));
  }

  /** What the two say differently of the three rows; a code of the one stands for one code of the other. */
  private differs(model: World): string | undefined {
    const [there, back] = [new Map<string, string>(), new Map<string, string>()];
    for (const [i, { text, codes, counts }] of model.rows.entries()) {
      const { text: words, vv } = this.read(i);
      if (words !== wordsOf(text)) return `${NAMES[i]} says ${words}, model ${text}`;
      if (!codes) continue;
      const all = Object.entries(JSON.parse(vv) as Record<string, number>);
      const own = [0, 1, 2].map((j) => all.find(([code]) => code === this.authorOf(j))?.[1] ?? 0);
      if (own.join() !== counts.join()) return `${NAMES[i]} counts ${own.join()}, model ${counts.join()}`;
      // Each has codes of its own spelling: they are the same where the rows that have one are the same.
      const firsts = all.map(([code]) => code).filter(isFirstCode);
      if (firsts.length !== codes.length) return `${NAMES[i]} has ${firsts.length} first codes, model ${codes.length}`;
      for (const code of firsts) back.set(code, `${back.get(code) ?? ""}${NAMES[i]}`);
      for (const code of codes) there.set(code, `${there.get(code) ?? ""}${NAMES[i]}`);
    }
    const [mine, its] = [back, there].map((held) => [...held.values()].sort().join());
    return mine === its ? undefined : `first codes at ${mine}, model ${its}`;
  }
}
