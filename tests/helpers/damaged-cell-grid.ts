/*
 * The grid column × damage × row × entry. An entry is tried only on the columns SQLite says it touches. By default that is
 * one damage of one row for each of those pairs, the next pair the next damage, and every cell of the known faults;
 * `DAMAGED_CELLS=every` tries all five damages of the first row and of the last.
 */
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  DamagedWorlds,
  MARK,
  damageCell,
  isNone,
  jsonColumns,
  keeps,
  keyOf,
  parts,
  type Column,
  type Compared,
  type Damage,
  type Hit,
} from "./damaged-cell.js";
import { plain, tryCells, type Cell, type Row } from "./damaged-cell-known.js";
import { changesBetween, COUNTED, rowsOf } from "./row-changes.js";
import { DERIVED, type Answer, type Call, type WriteEntry } from "./write-world.js";

/** Texts a write replaces whatever they say: the service makes them again, or the call names new files. */
const REPLACED: ReadonlySet<Column> = new Set([
  "agent_review_requests.completion_pages_json",
  "knowledge_pages.review_basis_json",
  "knowledge_pages.source_marks_json",
  "sessions.changed_file_changes_json",
  "sessions.changed_files_json",
  "sessions.changed_files_provenance_json",
  "sessions.request_fingerprint",
]);
/** Columns whose missing text is "not known" to every reader already, which is the right answer for a bad one too. */
const NOT_KNOWN: ReadonlySet<Column> = new Set(["knowledge_pages.review_basis_json", "sessions.request_fingerprint"]);
/** What differs rightly: the print of what a request asks about, and the Sessions it asks about because a list is missing. */
const RIGHTLY_ANOTHER = / (source_)?fingerprint$|^metadata_backfill_requests source_session_ids_json$/u;
const isReplaced = (column: Column) => REPLACED.has(column) || column.endsWith(".vv") || DERIVED.test(column);

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu;
const idsIn = (value: unknown): ReadonlySet<string> => new Set(JSON.stringify(value ?? null).match(UUID));

/** How a failure without a name of its own reads: a status of 500, or an Agent's plain text. "" for any other answer. */
function unnamedFailure({ failed, body }: Answer): string {
  if (!failed) return "";
  if (typeof body !== "object" || body === null) return plain(String(body));
  return "status" in body && Number(body.status) >= 500 ? `status ${String(body.status)}` : "";
}

/** Whether the row still stands while its bad text is nowhere any more. */
function isOverwritten(db: DatabaseSync, column: Column, { rowid, text }: Hit): boolean {
  if (!text.includes(MARK) || isReplaced(column)) return false;
  const [table, name] = parts(column);
  const row = db.prepare(`SELECT ${name} AS text FROM ${table} WHERE ${keyOf(table)} = ?`).get(rowid);
  return row !== undefined && row.text !== text && !keeps(db, MARK);
}

/** What a call answers and leaves on one database. */
interface Outcome {
  readonly answer: Answer;
  readonly left: ReturnType<typeof rowsOf>;
  /** The records that the row of the bad text names. */
  readonly own: ReadonlySet<string>;
  readonly isLost: boolean;
}

/** Whether the call says that it did not do its work: by its status, or a page's check by a warning. */
const isDeclined = ({ failed, refused, body }: Answer) =>
  failed || refused || JSON.stringify(body).includes('"progress_stale"');

/** What is wrong in an answer beside a bad text. */
function saidWrongly({ answer, own }: Outcome, whole: Outcome, empty: Outcome): string[] {
  const said = JSON.stringify(answer.body);
  if (said === JSON.stringify(whole.answer.body)) return [];
  const named = idsIn(answer.body);
  const missed = [...idsIn(whole.answer.body)].filter((id) => !named.has(id) && !own.has(id));
  return [
    ...(missed.length > 0 ? [`misses ${missed.length} other records`] : []),
    ...(said === JSON.stringify(empty.answer.body) ? ["answers as if it was empty"] : []),
    ...(said.includes(MARK) && !said.includes("unreadable") ? ["gives the bad text as a value"] : []),
  ];
}

/** One entry on the seeded database, whole and with one bad text. */
class Subject {
  private readonly compared = new Map<string, Outcome>();

  public constructor(
    private readonly worlds: DamagedWorlds,
    private readonly entry: WriteEntry,
    private readonly call: Call,
  ) {}

  /** The JSON columns the call reads or writes. */
  public async columns(): Promise<Column[]> {
    const { reads, writes } = await this.worlds.touchedBy(this.entry, this.call);
    return jsonColumns(this.worlds.open().user.databaseHandle).filter((name) => reads.has(name) || writes.has(name));
  }

  public onWhole(): Promise<Outcome> {
    return this.outcome();
  }

  /** What is wrong with the call beside the bad text, "" for nothing; none where no row can hold the text. */
  public async resultOf({ column, damage, row }: Cell): Promise<string | undefined> {
    const outcome = await this.outcome({ column, damage, row });
    if (!outcome) return undefined;
    const failure = unnamedFailure(outcome.answer);
    if (failure) return `throws ${failure}`;
    if (isDeclined(outcome.answer) || isNone(column, damage) || NOT_KNOWN.has(column)) return "";
    const whole = await this.on("respelled", column, row);
    const moved = changesBetween(whole.left, outcome.left).filter(
      (change) => change !== parts(column).join(" ") && !COUNTED.test(change) && !RIGHTLY_ANOTHER.test(change),
    );
    return [
      ...saidWrongly(outcome, whole, await this.on("empty", column, row)),
      ...(moved.length > 0 ? [`leaves another ${moved.join(", ")}`] : []),
      ...(outcome.isLost ? ["loses the bad text"] : []),
    ].join("; ");
  }

  /** The call beside a text it can read. */
  private async on(compared: Compared, column: Column, row: Row): Promise<Outcome> {
    const key = `${column} ${row} ${compared}`;
    const known = this.compared.get(key) ?? (await this.outcome({ column, damage: compared, row }))!;
    this.compared.set(key, known);
    return known;
  }

  private async outcome(): Promise<Outcome>;
  private async outcome(cell: Cell<Damage | Compared>): Promise<Outcome | undefined>;
  private async outcome(cell?: Cell<Damage | Compared>): Promise<Outcome | undefined> {
    const w = this.worlds.open(this.entry);
    const db = w.user.databaseHandle;
    const hit = cell && damageCell(db, cell.column, cell.damage, cell.row);
    if (cell && !hit) return undefined;
    const answer = await this.call(w, this.entry);
    return {
      answer,
      left: rowsOf(db),
      own: idsIn(hit?.record),
      isLost:
        cell !== undefined &&
        !answer.failed &&
        isOverwritten(db, cell.column, hit!) &&
        (await this.isKeptOtherwise(hit!)),
    };
  }

  /** Whether the call, on the whole database, leaves the text where it can be found; one that never does is asked to replace it. */
  private async isKeptOtherwise({ was }: Hit): Promise<boolean> {
    const w = this.worlds.open(this.entry);
    await this.call(w, this.entry);
    return keeps(w.user.databaseHandle, was);
  }
}

/** One test for each entry: its faults are those of the list, each with the very result that stands there. */
export function tryDamagedCells(entries: Readonly<Record<string, WriteEntry>>, callOf: (name: string) => Call): void {
  let worlds: DamagedWorlds;
  beforeAll(() => {
    worlds = new DamagedWorlds();
  });
  afterAll(() => worlds.close());

  it.for(Object.entries(entries).map(([name, entry], index) => ({ name, entry, index })))(
    "$name with one bad text",
    { timeout: 1_200_000 },
    async ({ name, entry, index }) => {
      const subject = new Subject(worlds, entry, callOf(name));
      const { answer } = await subject.onWhole();
      expect(unnamedFailure(answer), JSON.stringify(answer.body)).toBe("");
      const which = { rows: ["first", "last"], start: index } as const;
      await tryCells(name, await subject.columns(), which, (cell) => subject.resultOf(cell));
    },
  );
}
