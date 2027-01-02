/*
 * The grid column × damage × row × entry. An entry is tried only on the columns SQLite says it touches. By default that is
 * one damage of one row for each of those pairs, the next pair the next damage, and every cell with a known fault;
 * `DAMAGED_CELLS=every` tries all five damages of the first row and of the last.
 *
 * Three answers to a bad text differ from those to a good one, and each is right only while the whole of this holds:
 *
 *   the write puts another text over the bad one of a Session   ⟹ exactly one more event, which keeps the bad text
 *   the write is refused, as a part of what nobody can read     ⟹ no row is written
 *   the answer differs in the counter of a `writeRevision`      ⟹ it is that of the whole text, word for word, but for it
 *
 * An answer that says what it cannot read, or is refused by a name of its own and leaves every row, may say the rest as
 * beside an empty value: it is the word that sets the two apart.
 *
 * The first is what keeps the text at all (#659, R3), and a good text leaves no such event. The second cannot be compared
 * with the write of a whole text, which is not refused. The counter counts the rows a write changed, and a part nobody
 * spoke for is added only to a list that can be read.
 */
import { isDeepStrictEqual } from "node:util";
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
import { camel, fieldsReplaced, isOnlyRight, saidTwice, unreadableIn, unsaid } from "./damaged-cell-told.js";
import { changesBetween, COUNTED, rowsOf, type Rows } from "./row-changes.js";
import { DERIVED, type Answer, type Call, type WriteEntry, type WriteWorld } from "./write-world.js";

/** A save of a page takes its sources for checked and its writer for knowing them. */
const PAGE_SAVE = /^(?:PATCH \/api\/knowledge-pages\/:pageId|work_save_knowledge_page)(?: |$)/u;
/** A word of who read the page moves what its reader knew. */
const PAGE_CHECK = /^work_mark_knowledge_page_checked(?: |$)|^work_finalize_session that confirms a page/u;
/** A finalize that completes a start record. */
const COMPLETES =
  /^work_finalize_session (?:that completes |over a person's text|without a step |of a voided start record)/u;
/** Texts that the calls named here make anew, whatever stood there; any other call leaves them as they are. */
const MADE_ANEW: Partial<Record<Column, readonly RegExp[]>> = {
  "agent_review_requests.completion_pages_json": [/^work_submit_agent_review_verdicts(?: |$)/u],
  "knowledge_pages.review_basis_json": [PAGE_SAVE, PAGE_CHECK],
  "knowledge_pages.source_marks_json": [PAGE_SAVE],
  // The cell is of the call that completes the record; and once words are hidden, nothing that could tell them stays.
  "sessions.request_fingerprint": [COMPLETES, / masks a block$/u],
};
/** Columns whose bad text an event keeps once another is written over it. */
const KEPT_AS_EVENT: ReadonlySet<Column> = new Set([
  "session_decisions.left_json",
  "sessions.changed_file_changes_json",
  "sessions.changed_files_json",
  "sessions.changed_files_provenance_json",
  "sessions.verification_json",
  "sessions.work_summary_json",
]);
/** Columns whose missing text is "not known" to every reader already, which is the right answer for a bad one too. */
const NOT_KNOWN: ReadonlySet<Column> = new Set(["knowledge_pages.review_basis_json", "sessions.request_fingerprint"]);
/**
 * What differs rightly: the print of what a request asks about, the Sessions it asks about because a list is missing,
 * and the basis of a page, which says that it lacks the files of a source (`lack`), so that no Session is passed over.
 */
const RIGHTLY_ANOTHER =
  / (?:source_|session_)?fingerprint$|^metadata_backfill_requests source_session_ids_json$|^knowledge_pages review_basis_json$/u;
const isReplaced = (column: Column) =>
  column in MADE_ANEW || KEPT_AS_EVENT.has(column) || column.endsWith(".vv") || DERIVED.test(column);

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu;
const idsIn = (value: unknown): ReadonlySet<string> => new Set(JSON.stringify(value ?? null).match(UUID));

/** How a failure without a name of its own reads: a status of 500, or an Agent's plain text. "" for any other answer. */
function unnamedFailure({ failed, body }: Answer): string {
  if (!failed) return "";
  if (typeof body !== "object" || body === null) return plain(String(body));
  return "status" in body && Number(body.status) >= 500 ? `status ${String(body.status)}` : "";
}

/** The bad text, where the row still stands and says something else now. */
function textReplaced(db: DatabaseSync, column: Column, { rowid, text }: Hit): string | undefined {
  const [table, name] = parts(column);
  const row = db.prepare(`SELECT ${name} AS text FROM ${table} WHERE ${keyOf(table)} = ?`).get(rowid);
  return row !== undefined && row.text !== text ? text : undefined;
}

const hasVersionOf = (db: DatabaseSync, { record }: Hit): boolean =>
  db
    .prepare("SELECT 1 FROM knowledge_page_versions WHERE page_id = ? AND version = ?")
    .get(record.id as string, record.version as number) !== undefined;

/** Whether the row still stands while its bad text is nowhere any more. */
function isOverwritten(db: DatabaseSync, column: Column, hit: Hit): boolean {
  if (!hit.text.includes(MARK) || isReplaced(column)) return false;
  // Each version of a page keeps its sections in a row of its own.
  if (column === "knowledge_pages.sections_json" && hasVersionOf(db, hit)) return false;
  return textReplaced(db, column, hit) !== undefined && !keeps(db, MARK);
}

/** The answer as it is compared: without how many writes the database has seen, and what a sealed token holds. */
const saidBy = ({ body }: Answer) =>
  JSON.stringify(body)
    .replace(/("writeRevision":"[0-9a-f]+)\.\d+"/gu, '$1"')
    .replace(/"reviewToken":"[^"]+"/gu, '"reviewToken":""');

/**
 * The outcomes that refuse a record because of a part nobody can read, a key under which nothing can be compared among
 * them, and a write that rests on a part read while it could be: the record comes with the refusal, marked.
 */
const NAMED_REFUSAL =
  /"stored_value_unreadable"|"outcome":"report_synthesis_request_not_ready"|"outcome":"version_conflict".*"unreadable":\[|"cause":"unconfirmed"|讀不懂，無法確認/u;

type Left = ReadonlyMap<string, Rows>;

interface Kept {
  readonly field?: unknown;
  readonly previous?: { readonly unreadable?: unknown };
}
function keptBy({ details_json: json }: Record<string, unknown>): Kept | null {
  try {
    return JSON.parse(String(json ?? null)) as Kept | null;
  } catch {
    return null; // The damaged text itself.
  }
}

/**
 * The rows with the events by their order, since one more event moves the made-up IDs on; without the one that keeps the
 * bad text, and without those the call made to keep the parts of a good one.
 */
function withoutKept({ before, left, replaced }: Outcome, column: Column): { left: Left; kept: number } {
  const ofColumn = new RegExp(`^${camel(parts(column)[1])}(?:\\.|$)`, "u");
  const events = [...left.get("work_events")!.entries()].map(([key, event]) => {
    const kept = keptBy(event);
    const isBad = replaced !== undefined && kept?.previous?.unreadable === replaced;
    const isNew = !before.get("work_events")!.has(key);
    return { event, isBad, isPart: isNew && ofColumn.test(String(kept?.field)) };
  });
  const told = events.filter(({ isBad, isPart }) => !isBad && !isPart);
  const byPlace = (rows: ReadonlyArray<Record<string, unknown>>, name = "") =>
    rows.map((row, index) => [`${name}${index}`, { ...row, id: null }] as const);
  // The other rows a call adds come after the event, so their made-up IDs are moved on as well.
  const others = new Map(
    [...left].map(([table, rows]) => {
      const isNew = ([key]: readonly [string, unknown]) => !before.get(table)!.has(key);
      const added = [...rows].filter(isNew).map(([, row]) => row);
      return [table, new Map([...[...rows].filter((row) => !isNew(row)), ...byPlace(added, "new ")])];
    }),
  );
  const kept = events.filter(({ isBad }) => isBad).length;
  return { left: others.set("work_events", new Map(byPlace(told.map(({ event }) => event)))), kept };
}

/** What a call answers and leaves on one database. */
interface Outcome {
  readonly answer: Answer;
  /** The rows before the call, with the bad text in place. */
  readonly before: Left;
  readonly left: Left;
  /** The records that the row of the bad text names. */
  readonly own: ReadonlySet<string>;
  /** The ID of that row. */
  readonly row: unknown;
  /** The Session of that row. */
  readonly sessionId: unknown;
  readonly isLost: boolean;
  readonly isMadeAnew: boolean;
  /** The bad text that the call wrote another over, where an event has to keep it. */
  readonly replaced?: string;
}

/** Whether the call says that it did not do its work: by its status, or a page's check by a warning. */
const isDeclined = ({ failed, refused, body }: Answer) =>
  failed || refused || JSON.stringify(body).includes('"progress_stale"');

/** What a call answers that does none of its work. */
const REFUSED = /^(?:rejected|skipped|not_found|version_conflict)$|_conflict$|_rejected$|_not_ready$|^invalid_/u;
const outcomeOf = ({ body }: Answer): string =>
  typeof body === "object" && body !== null && "outcome" in body ? String(body.outcome) : "";

/** How often an answer says that it lacks something, or that a text it wrote over may be the user's: nothing shows whose. */
const TELLS =
  /unreadable\w*"(?!:(?:0|false|null))|cannot be read|"state":"(?:pending|partial)"|"reason":"skipped"|"partial":true|Truncated":true|"text_replaced"/giu;
/** What ends at the limit of a page or of a scan says so beside a good text too. */
const AT_LIMIT = /"state":"partial","reason":"(?:page_limit|scan_window)"/gu;
const tells = (said: string): number =>
  (said.replace(AT_LIMIT, "").match(TELLS)?.length ?? 0) +
  fieldsReplaced(Object(JSON.parse(said)) as Readonly<Record<string, unknown>>);
const tellsMore = (said: string, whole: string) => tells(said) > tells(whole);

/** What is wrong in an answer beside a bad text. A derived table with one is made again, and the answer says it is behind. */
function saidWrongly(
  { answer, own, row, sessionId }: Outcome,
  whole: Outcome,
  empty: Outcome,
  column: Column,
  isLimited: boolean,
): string[] {
  const said = saidBy(answer);
  if (said === saidBy(whole.answer)) return [];
  const isTold = tellsMore(said, saidBy(whole.answer));
  const named = idsIn(answer.body);
  // What only the bad text leads to is out of reach; an answer that says so misses no more than beside an empty one.
  const reachable = isTold && DERIVED.test(column) ? new Set() : idsIn((isTold ? empty : whole).answer.body);
  const atFirst = idsIn(whole.answer.body);
  const missed = [...atFirst].filter((id) => reachable.has(id) && !named.has(id) && !own.has(id));
  // On a page that ends at its limit, the record comes, or comes once more, in place of the last one.
  const timesIn = (text: string) => (typeof row === "string" ? text.split(row).length : 0);
  const isIn = isLimited && timesIn(said) > timesIn(saidBy(whole.answer));
  const wholeBody: unknown = JSON.parse(saidBy(whole.answer));
  const saidBody: unknown = JSON.parse(said);
  const isAsIfEmpty = said === saidBy(empty.answer) && !isTold && !isOnlyRight(wholeBody, saidBody, column);
  return [
    ...(missed.length > Number(isIn) ? [`misses ${missed.length} other records`] : []),
    ...(isAsIfEmpty ? ["answers as if it was empty"] : []),
    ...(said.includes(MARK) && !isTold ? ["gives the bad text as a value"] : []),
    ...unsaid(wholeBody, saidBody, column, row, sessionId).map((place) => `says nothing at ${place}`),
  ];
}

/** Up to where a page is checked; nobody judged a Session by a text nobody can read, so only a save of another text moves it. */
const PLACE = [
  "sections_json",
  "covered_through_completed_at",
  "covered_through_session_id",
  "checked_through_session_id",
  "reviewed_through_revision",
] as const;

/** Whether a page whose sections still cannot be read counts as checked up to another Session. */
function isMovedUnread({ before, left, row }: Outcome, column: Column): boolean {
  if (column !== "knowledge_pages.sections_json") return false;
  const [was, is] = [before, left].map((rows) =>
    [...rows.get("knowledge_pages")!.values()].find(({ id }) => id === row),
  );
  if (!was || !is) return false;
  return is.sections_json === was.sections_json && PLACE.some((name) => is[name] !== was[name]);
}

/** What a call left otherwise than it does beside a good text, and whether the bad one is still to be found. */
function leftWrongly(outcome: Outcome, whole: Outcome, column: Column): string[] {
  const { answer, before, left, isLost, replaced } = outcome;
  const own = withoutKept(outcome, column);
  // The Sessions of a request nobody can read are not known to be covered: they are asked about again, and it is said.
  const isAskedAgain = (change: string) =>
    change === "knowledge_candidate_requests +" && /"unreadableRequests":[1-9]/u.test(saidBy(answer));
  // A page nobody can read is not said to be checked: it stays as it was, and it is said.
  const isHeld = (change: string) =>
    change.startsWith("knowledge_pages ") &&
    /"sections_unreadable"/u.test(saidBy(answer)) &&
    isDeepStrictEqual(left.get("knowledge_pages"), before.get("knowledge_pages"));
  // A step nobody can read is not said to be replaced: every item stays as it was, and it is said.
  const statusesOf = (rows: Left) => [...rows.get("outstanding_items")!].map(([key, { status }]) => [key, status]);
  const isStepHeld = (change: string) =>
    change === "outstanding_items status" &&
    /"next_steps_unreadable"|"keptUnlisted"/u.test(saidBy(answer)) &&
    isDeepStrictEqual(statusesOf(left), statusesOf(before));
  const moved = changesBetween(withoutKept(whole, column).left, own.left).filter(
    (change) =>
      change !== parts(column).join(" ") &&
      !COUNTED.test(change) &&
      !RIGHTLY_ANOTHER.test(change) &&
      !isAskedAgain(change) &&
      !isHeld(change) &&
      !isStepHeld(change),
  );
  return [
    ...(moved.length > 0 ? [`leaves another ${moved.join(", ")}`] : []),
    ...(isMovedUnread(outcome, column) ? ["moves the place of a page nobody can read"] : []),
    ...(isLost || (replaced !== undefined && own.kept === 0) ? ["loses the bad text"] : []),
    ...(own.kept > 1 ? [`keeps the bad text ${own.kept} times`] : []),
  ];
}

/** The world with what the entry copies from a read made now, or what that read answers instead. */
function readAgain(w: WriteWorld, { copied }: WriteEntry): WriteWorld | string {
  try {
    return { ...w, found: { ...w.found, ...copied?.(w) } };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** One entry on the seeded database, whole and with one bad text. */
class Subject {
  private readonly compared = new Map<string, Outcome>();

  public constructor(
    private readonly worlds: DamagedWorlds,
    private readonly name: string,
    private readonly entry: WriteEntry,
    private readonly call: Call,
    /** Whether what the input repeats from a read is read once the text is bad. */
    private readonly isReadAfter = false,
  ) {}

  /** The JSON columns the call reads or writes. */
  public async columns(): Promise<Column[]> {
    const { reads, writes } = await this.worlds.touchedBy(this.entry, this.call);
    return jsonColumns(this.worlds.open().user.databaseHandle).filter((name) => reads.has(name) || writes.has(name));
  }

  public onWhole(): Promise<Outcome> {
    return this.outcome();
  }

  /** Whether the call writes over a text that it has no reason to make anew. */
  private isMadeAnew({ cell, hit, db }: { cell: Cell<Damage | Compared>; hit: Hit; db: DatabaseSync }): boolean {
    const made = MADE_ANEW[cell.column];
    return (
      made !== undefined &&
      !made.some((call) => call.test(this.name)) &&
      textReplaced(db, cell.column, hit) !== undefined
    );
  }

  /** What is wrong with the call beside the bad text, "" for nothing; none where no row can hold the text. */
  public async resultOf({ column, damage, row }: Cell): Promise<string | undefined> {
    const outcome = await this.outcome({ column, damage, row });
    if (!outcome) return undefined;
    const failure = unnamedFailure(outcome.answer);
    if (failure) return `throws ${failure}`;
    if (outcome.isMadeAnew) return "writes over a text it was not asked about";
    if (NAMED_REFUSAL.test(JSON.stringify(outcome.answer.body)))
      return isDeepStrictEqual(outcome.left, outcome.before) ? "" : "refuses and writes";
    if (isDeclined(outcome.answer) || isNone(column, damage) || NOT_KNOWN.has(column)) return "";
    const whole = await this.on("respelled", column, row);
    return [
      ...saidWrongly(outcome, whole, await this.on("empty", column, row), column, /\blimit=/u.test(this.name)),
      ...saidTwice(outcome.answer.body, /^(?:[A-Z]+ |work_export_)/u.test(this.name)).map(
        (place) => `says two things at ${place}`,
      ),
      ...leftWrongly(outcome, whole, column),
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
    const asked = this.isReadAfter ? readAgain(w, this.entry) : w;
    const before = rowsOf(db);
    const answer = typeof asked === "string" ? { failed: true, body: asked } : await this.call(asked, this.entry);
    return {
      answer,
      before,
      left: rowsOf(db),
      own: idsIn(hit?.record),
      row: hit?.record.id,
      sessionId: hit?.record.session_id ?? hit?.record.id,
      isLost:
        cell !== undefined &&
        !answer.failed &&
        isOverwritten(db, cell.column, hit!) &&
        (await this.isKeptOtherwise(hit!)),
      isMadeAnew: cell !== undefined && this.isMadeAnew({ cell, hit: hit!, db }),
      replaced: cell && KEPT_AS_EVENT.has(cell.column) ? textReplaced(db, cell.column, hit!) : undefined,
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

  const tried = Object.entries(entries).flatMap(([name, entry]) => [
    { title: name, name, entry, isReadAfter: false },
    ...(entry.copied ? [{ title: `${name}, read once the text is bad`, name, entry, isReadAfter: true }] : []),
  ]);
  it.for(tried.map((each, index) => ({ ...each, index })))(
    "$title with one bad text",
    { timeout: 1_200_000 },
    async ({ title, name, entry, isReadAfter, index }) => {
      const subject = new Subject(worlds, name, entry, callOf(name), isReadAfter);
      const { answer } = await subject.onWhole();
      expect(answer.failed, JSON.stringify(answer.body)).toBe(false);
      expect(outcomeOf(answer), "a call refused beside a good text tries nothing").not.toMatch(REFUSED);
      expect(unreadableIn(answer.body), JSON.stringify(answer.body)).toBe(0);
      const which = { rows: ["first", "last"], start: index } as const;
      await tryCells(title, await subject.columns(), which, (cell) => subject.resultOf(cell));
    },
  );
}
