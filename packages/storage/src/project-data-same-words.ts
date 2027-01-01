import type { DatabaseSync } from "node:sqlite";
import {
  standingOf,
  type ImportDifferenceTie,
  type ImportSide,
  type ProjectDataCarriedTable,
  type ProjectDataImportConflictCategory,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import {
  closedCopy,
  byPlace,
  closedOnlyByList,
  projectedRows,
  readAsStored,
  withLeavingTimes,
  type PlacedRow,
} from "./outstanding-item-membership.js";
import { gainsOpenWork, isUnreadableLeft, storedLeft, withUnsaidPart } from "./decision-left.js";
import { differenceKey, type CopiesText, type RowSide } from "./project-data-differences.js";
import { rowsBy } from "./project-data-file-versions.js";
import type { RowVerdict } from "./project-data-row-verdict.js";
import { hydrateRow } from "./project-data-spill.js";
import { importedForm, type SessionLists } from "./project-data-stored-lists.js";
import { listedDecisions, listedOrigins } from "./session-content.js";
import { defaultReviewStatus, rowCarriesVerdict, saidOnceGone, type DecisionSaid } from "./session-decision-service.js";
import { summaryList } from "./summary-lists.js";

type ListedTable = "session_decisions" | "outstanding_items";
type VersionedRow = ProjectDataRow & { vv: string };

export interface PlannedSession {
  row: ProjectDataRow;
  disposition: string;
  /** Whether a person is asked about it, and the copy they took. */
  asked?: boolean;
  taken?: ImportSide;
  category?: ProjectDataImportConflictCategory;
  reason?: string;
  copies?: CopiesTaken;
}

/** What a row the import writes is made of, where cells of one copy are read on the other (`settleCopies`). */
export interface CopiesTaken {
  /** The copy it is, but for those cells. */
  base: ImportSide;
  /** The copy the work summary of a Session is from, whose lists therefore stay. */
  list: ImportSide;
  /** The file's row as it was sent. */
  sent: ProjectDataRow;
}

/** The side whose lists a planned Session leaves. */
export const listSideOf = ({ copies, disposition }: PlannedSession): ImportSide =>
  copies?.list ?? (disposition === "update" ? "file" : "local");

/** Why an import leaves a newer copy out. */
type Refusal = Required<Pick<PlannedSession, "category" | "reason">>;

/** Words both sides list in one Session, each under an ID the other does not list. */
interface Pair {
  table: ListedTable;
  local: ProjectDataRow;
  file: ProjectDataRow;
  /** Whether the two say another state, or neither row says theirs any more once its own copies are merged. */
  apart: boolean;
  /** Whether the file holds nothing of it that this computer lacks. */
  known: boolean;
}

interface ListLine {
  text: string;
  row?: ProjectDataRow | undefined;
}

/** A Session nobody has settled the makers of. */
interface OpenMakers {
  /** Whether the Session is left as it is here, so that only a side of it settles them. */
  sessionStays: boolean;
  /** Its decisions whose copies name another maker, but for those that settle theirs. */
  decisions: readonly string[];
}

const refusedAs = ({ category, reason }: Partial<Refusal>): Refusal | undefined =>
  category && reason ? { category, reason } : undefined;

const orNull = (value: unknown) => value ?? null;

const carriesVerdict = (row: ProjectDataRow) => rowCarriesVerdict(row as Parameters<typeof rowCarriesVerdict>[0]);

/** What a person or an Agent gave a decision; its times are no part of it. */
function reviewOf(row: ProjectDataRow): unknown[] {
  if (!carriesVerdict({ ...row, review_request_id: null })) return [];
  const { review_status: status, reviewed_by: by, review_reason: reason, knowledge_id: knowledge } = row;
  const given = [status === "pending" ? null : status, by, reason, knowledge].map(orNull);
  return given.some((each) => each !== null) ? given : [];
}

const NO_REVIEW = "[]";

const KINDS = {
  session_decisions: {
    owner: "session_id",
    section: "decisions",
    told: "makers",
    read: `SELECT id, session_id, position, text, origin, left_json, retired_at, vv, review_status, reviewed_by,
                  review_reason, reviewed_at, knowledge_id FROM session_decisions
            WHERE session_id IN (SELECT value FROM json_each(?))`,
    stateOf: (row: ProjectDataRow) => JSON.stringify(reviewOf(row)),
  },
  outstanding_items: {
    owner: "source_session_id",
    section: "nextSteps",
    told: "items",
    read: `SELECT id, source_session_id, position, text, status, retired_at, updated_at, vv FROM outstanding_items
            WHERE source_session_id IN (SELECT value FROM json_each(?))`,
    stateOf: (row: ProjectDataRow) => String(row.status),
  },
} as const;
const LISTED = Object.keys(KINDS) as ListedTable[];

const idOf = (row: ProjectDataRow) => String(row.id);
const isListed = (row: ProjectDataRow) => orNull(row.retired_at) === null;
const placeOf = (row: ProjectDataRow) => ({ id: idOf(row), position: Number(row.position) });
const inOrder = (rows: readonly ProjectDataRow[]) =>
  [...rows].sort((one, other) => byPlace(placeOf(one), placeOf(other)));
const covers = (here: ProjectDataRow, file: ProjectDataRow) =>
  ["same", "older"].includes(standingOf(String(file.vv), String(here.vv)));

/** The codes the page has words for, each after a tab, then what was written. */
function stateLine({ table, local, file }: Pair, row: ProjectDataRow): string {
  if (table === "outstanding_items") return `\t${String(row.status)}`;
  const [[, , ours, mine], [, , theirs, other]] = [reviewOf(local), reviewOf(file)];
  const [status, by, reason, knowledge] = reviewOf(row);
  const written = ours === theirs && mine !== other ? (reason ?? knowledge) : reason;
  const codes = [status ?? (row.review_status === "pending" ? "pending" : null), by].filter((code) => code);
  return `${codes.map((code) => `\t${String(code)}`).join("")}${written ? `\n${String(written)}` : ""}`;
}

/**
 * The decisions and outstanding items the Sessions of a file list, here and there. Rows of one ID are merged by their
 * own counts. Which words are listed, in what order, who made each decision and what is left of it, one that left the
 * list included, is the Session's, and so is the choice between two rows of the same words that say another state: no
 * order is told between them, so a person is asked.
 */
export class SameWords {
  private readonly here: Readonly<Record<ListedTable, ReadonlyMap<string, ProjectDataRow[]>>>;
  private readonly file: Readonly<Record<ListedTable, ReadonlyMap<string, ProjectDataRow[]>>>;
  private readonly fileSessions: ReadonlyMap<string, ProjectDataRow>;
  private readonly pairs = new Map<string, readonly Pair[]>();
  /** What was answered for the rows of a question, by `differenceKey`. */
  private readonly answers = new Map<string, RowSide>();
  /** The rows that stay for an answer: each counts it as a change made here. */
  private readonly chosen = new Map<string, ImportSide>();
  private readonly makers = new Map<string, DecisionSaid>();
  /** The Sessions of the file whose list stays with a maker that only a row leaving it here names. */
  private readonly remadeSessions = new Set<string>();
  /** The item that stands for another of the same words: the file's for the one here, until the one that stays is told. */
  private readonly itemFor = new Map<string, string>();
  private readonly openMakers = new Map<string, OpenMakers>();
  /** Every decision of an open group, also one whose own order would settle it. */
  private readonly openDecisions = new Set<string>();
  private readonly refusals = new Map<string, Refusal>();
  /** The decisions whose copy here says something of what is left that nobody can read, and the copies of the file. */
  private readonly unreadableLeft = new Set<string>();
  /** What is left of a decision here whose own text nobody can read, as the file has it of the same version. */
  private readonly filledLeft = new Map<string, ProjectDataRow[string]>();
  /** The Sessions of the file where that is so of its copy of a decision, and this computer has another one. */
  private readonly tornLeft = new Set<string>();

  /** The row that gives its place up, and the one of the same words that takes it. */
  public readonly swaps = new Map<string, string>();
  /** The local decisions that go, and the row of the file that stays for each. */
  public readonly followed: Array<{ from: string; to: string }> = [];

  public constructor(
    db: DatabaseSync,
    file: Readonly<Record<ProjectDataCarriedTable, readonly ProjectDataRow[]>>,
    private readonly rules: {
      stored: ReadonlyMap<string, ProjectDataRow>;
      lists: SessionLists;
      sides: ReadonlyMap<string, RowSide>;
      /** Whether this import writes a copy that was made knowing the one here. */
      takesNewer: (table: ListedTable | "sessions", row: ProjectDataRow) => boolean;
      /** What the counts of the two copies of a decision tell this import to do. */
      verdictOf: (here: ProjectDataRow, file: ProjectDataRow) => RowVerdict;
    },
  ) {
    this.fileSessions = new Map(file.sessions.map((row) => [idOf(row), row]));
    const there = (table: ListedTable) => rowsBy(file[table], KINDS[table].owner);
    const here = (table: ListedTable, ids: Iterable<string>) =>
      rowsBy(db.prepare(KINDS[table].read).all(JSON.stringify([...ids])) as ProjectDataRow[], KINDS[table].owner);
    const stored = here("session_decisions", this.fileSessions.keys());
    const sent = [...there("session_decisions")].map(
      ([id, rows]) => [id, this.saidInFile(rows, stored.get(id))] as const,
    );
    this.file = { session_decisions: new Map(sent), outstanding_items: there("outstanding_items") };
    const decisions = new Map([...stored].map(([id, rows]) => [id, this.readableLeft(rows, id)]));
    // What is left of a decision can be an item here that the file does not hold, though its Session lists the step.
    const saying = [...decisions.values(), ...this.file.session_decisions.values()]
      .flat()
      .filter((row) => row.left_json);
    const ofItems = new Set([
      ...this.file.outstanding_items.keys(),
      ...saying.map((row) => String(row[KINDS.session_decisions.owner])),
    ]);
    this.here = { session_decisions: decisions, outstanding_items: here("outstanding_items", ofItems) };
  }

  /** Whether what is left of this decision cannot be read here, so that no copy of it can be compared or taken. */
  public hasUnreadableLeft(id: string): boolean {
    return this.unreadableLeft.has(id);
  }

  /**
   * Nobody can tell a value they cannot read from the one of the file, so it asks nothing and changes no other row: the
   * decision reads as the file has it. Its row takes that where both are one version, and else stays as it is stored.
   */
  private readableLeft(rows: readonly ProjectDataRow[], sessionId: string): ProjectDataRow[] {
    const file = this.file.session_decisions.get(sessionId) ?? [];
    const taken = new Set(rows.map(idOf));
    return rows.map((row) => {
      if (!isUnreadableLeft(row.left_json)) return row;
      const copy =
        file.find((each) => idOf(each) === idOf(row)) ??
        file.find((each) => each.text === row.text && isListed(each) === isListed(row) && !taken.has(idOf(each)));
      const filled = copy && this.fillsLeft(row, copy);
      if (filled) this.filledLeft.set(idOf(row), copy.left_json!);
      for (const each of [row, ...(copy ? [copy] : [])]) {
        if (!filled) this.unreadableLeft.add(idOf(each));
        taken.add(idOf(each));
      }
      return { ...row, origin: copy?.origin ?? row.origin!, left_json: copy?.left_json ?? null };
    });
  }

  private fillsLeft(here: ProjectDataRow, file: ProjectDataRow): boolean {
    return (
      idOf(here) === idOf(file) &&
      standingOf(String(file.vv), String(here.vv)) === "same" &&
      file.left_json !== undefined &&
      !isUnreadableLeft(file.left_json) &&
      this.rules.takesNewer("session_decisions", file)
    );
  }

  /** Whether the file's copy of a decision of the Session says something nobody can read of what is left. */
  public hasTornLeft(sessionId: string): boolean {
    return this.tornLeft.has(sessionId);
  }

  /** A copy of a decision here that nobody can read says nothing of what is left, as one from before it could. */
  private saidInFile(rows: readonly ProjectDataRow[], here: readonly ProjectDataRow[] = []): ProjectDataRow[] {
    return rows.map((row) => {
      const mine = isUnreadableLeft(row.left_json) && here.find(({ id }) => id === row.id);
      if (!mine) return row;
      if (mine.left_json !== row.left_json) this.tornLeft.add(String(row.session_id));
      const { left_json: _unreadable, ...said } = row;
      return said;
    });
  }

  /** Who made each decision a Session here lists, and what is left of it. */
  public originsHere(sessionId: string): unknown[] {
    const session = this.rules.stored.get(sessionId);
    return session ? listedOrigins(session, this.withLeft(this.here.session_decisions.get(sessionId) ?? [])) : [];
  }

  /**
   * The decisions with what is left of each in the items that stand for the ones it names, so that two copies that name
   * one item by two IDs say the same. A copy from before a decision could say it says what the one here does.
   */
  public withLeft(decisions: readonly ProjectDataRow[]): ProjectDataRow[] {
    return decisions.map((row) => {
      const left = this.leftOf(row);
      return left === row.left_json ? row : { ...row, left_json: left! };
    });
  }

  /** What the two copies of a decision say is left of it, as a person is shown it. */
  public leftTexts(local: ProjectDataRow, file: ProjectDataRow): Record<ImportSide, string> {
    const lines = (row: ProjectDataRow) => this.leftLines(row).join("\n");
    return { local: lines(local), file: lines(file) };
  }

  /** Whether the Session is a question for what it lists in the same words. */
  public asks(sessionId: string): boolean {
    return this.pairsOf(sessionId).some(({ apart, known }) => apart && !known);
  }

  /** What the two copies of a Session say of the words they list, where makers or states differ. */
  public differing(sessionId: string): CopiesText<"makers" | "items"> {
    return Object.fromEntries(
      LISTED.flatMap((table) => {
        const lines = this.linesOf(table, sessionId);
        return lines ? [[KINDS[table].told, lines]] : [];
      }),
    );
  }

  /** Settles every pair once the Sessions are planned, and who made each decision of the list that stays. */
  public settle(sessions: readonly PlannedSession[]): void {
    for (const session of sessions) {
      const id = idOf(session.row);
      if (!this.rules.stored.has(id)) continue;
      const winner = listSideOf(session);
      for (const pair of this.pairsOf(id)) this.settlePair(pair, session, winner);
      this.settleMakers(session, winner);
    }
  }

  /** What was answered for a row with its Session; undefined where its own counts settle it. */
  public answerOf(table: string, id: string): RowSide | undefined {
    return this.answers.get(`${table} ${id}`);
  }

  /** The side a row that stays for an answer is of. */
  public chosenOf(table: string, id: string): ImportSide | undefined {
    return this.chosen.get(`${table} ${id}`);
  }

  /** The rows here that stay for an answer and that the file does not hold. */
  public chosenHere(table: string): VersionedRow[] {
    return [...this.pairs.values()]
      .flat()
      .filter((pair) => pair.table === table && this.chosenOf(table, idOf(pair.local)) === "local")
      .map(({ local }) => local as VersionedRow)
      .filter((row) => !this.copyOf(this.file, table as ListedTable, row));
  }

  /**
   * A decision as the list that stays has it: decided by whom that list says, with what it says is left. One nobody
   * reviewed can be stored as waiting or as confirmed where its maker asks for no review, which is one state, so both
   * copies are read as one.
   */
  public withMaker(given: ProjectDataRow): ProjectDataRow {
    const filled = this.filledLeft.get(idOf(given));
    const row = filled !== undefined && isUnreadableLeft(given.left_json) ? { ...given, left_json: filled } : given;
    const said = this.makers.get(idOf(row));
    if (said === undefined) return this.withLeft([row])[0]!;
    const { origin, left } = said;
    const status = carriesVerdict(row) ? row.review_status! : defaultReviewStatus(origin);
    return origin === row.origin && status === row.review_status && left === row.left_json
      ? row
      : { ...row, origin, review_status: status, left_json: left ?? null };
  }

  /**
   * A Session and those of its decisions whose copies name another maker are taken and counted together: none of them
   * is, while a maker is open. A side of the Session settles it, by an answer or by its order; where the Session is no
   * question and has no order, the decisions do, each by an answer or by an order of its own.
   */
  public isOpen(table: string, id: string): boolean {
    if (table === "sessions") return this.openMakers.has(id);
    return table === "session_decisions" && this.openDecisions.has(id);
  }

  /** Whether the Session taken from the file says more here than in the file, which is a change made here. */
  public isRemade(sessionId: string): boolean {
    return this.remadeSessions.has(sessionId);
  }

  /** Whether only its decisions can settle who made them, so that none can where one of them is refused. */
  public asksByDecisions(sessionId: string): boolean {
    return this.openMakers.get(sessionId)?.sessionStays === false;
  }

  /** Why a decision is left out with its group, and so is no question. */
  public refusalOf(table: string, id: string): Refusal | undefined {
    return table === "session_decisions" ? this.refusals.get(id) : undefined;
  }

  /** What each open group waits for, of the rows `listed` finds among the questions. */
  public ties(listed: (table: VersionedTable, id: string) => ImportDifferenceTie["on"]): ImportDifferenceTie[] {
    return [...this.openMakers].flatMap(([sessionId, { sessionStays, decisions }]) => {
      const waiting = decisions.flatMap((id) => listed("session_decisions", id));
      const on = sessionStays ? listed("sessions", sessionId) : waiting;
      const byItself = !sessionStays && waiting.length === 1;
      return waiting.length === 0 || byItself ? [] : [{ waiting: waiting.map(({ name: _, ...record }) => record), on }];
    });
  }

  /** The decisions here that another maker, or something else that is left, is written on. */
  public remade(): ProjectDataRow[] {
    return [...this.here.session_decisions.values()].flat().flatMap((row) => {
      if (this.hasUnreadableLeft(idOf(row))) return [];
      const next = this.withMaker(row);
      return next.origin === row.origin && next.left_json === row.left_json ? [] : [next];
    });
  }

  /** What a preview depends on beside the rows it lists: the rows here that the file knows under another ID. */
  public digest(): unknown[] {
    return [...this.pairs.values()].flat().map(({ local, file }) => [local.id, local.vv, file.id]);
  }

  private settleMakers(session: PlannedSession, winner: ImportSide): void {
    const { row, disposition, asked } = session;
    const id = idOf(row);
    const decisions = (side: ImportSide) => (side === "file" ? this.file : this.here).session_decisions.get(id) ?? [];
    const settle = (decision: string, listed: ProjectDataRow) => {
      if (this.makers.has(decision)) return;
      const said = this.saidBy(listed, winner);
      this.makers.set(decision, said);
      if (said.origin !== listed.origin) this.remadeSessions.add(id);
    };
    for (const listed of decisions(winner).filter(isListed))
      settle(this.swaps.get(idOf(listed)) ?? idOf(listed), listed);
    // Two Sessions that list the same can still have an order. Without one, and unasked, no side is taken: what left
    // the list is then asked about by itself.
    const byOrder = !asked && ["update", "skip"].includes(disposition);
    const [side, other] = byOrder ? this.winnersOf(id) : [winner];
    if (side && !other) for (const left of decisions(side)) settle(idOf(left), left);
    const theirs = new Map(decisions("file").map((decision) => [idOf(decision), decision]));
    const apart = decisions("local").filter((mine) => !this.saysAlike(mine, theirs.get(idOf(mine)) ?? mine));
    const sessionStays = !["update", "skip", "keep"].includes(disposition);
    // Alike, with no order told: the Session is no question, and each decision settles its own maker.
    const alone = other ? apart.filter((mine) => !this.isSettledAlone(mine, theirs.get(idOf(mine))!)) : [];
    if (!sessionStays && alone.length === 0) return;
    this.openMakers.set(id, { sessionStays, decisions: (sessionStays ? apart : alone).map(idOf) });
    const refusal = sessionStays ? refusedAs(session) : this.refusalAmong(alone, theirs);
    for (const mine of apart) {
      this.openDecisions.add(idOf(mine));
      if (refusal) this.refusals.set(idOf(mine), refusal);
    }
  }

  private saysAlike(here: ProjectDataRow, file: ProjectDataRow): boolean {
    return here.origin === file.origin && this.leftOf(here) === this.leftOf(file);
  }

  /**
   * What a side says of its decision. A file from before a decision could say what is left is a write that says nothing
   * of it: open work it brings may belong to the decision, as with any such write (`storeDecisionsLeft`), and where it
   * names no maker, a row that leaves the list with it can. Between two copies of one row no maker is joined.
   */
  private saidBy(row: ProjectDataRow, side: ImportSide): DecisionSaid {
    const origin = row.origin as DecisionSaid["origin"];
    if (side === "local" || row.left_json !== undefined) return { origin, left: this.leftOf(row) };
    const sessionId = String(row.session_id);
    const [read] = this.withLeft([row]);
    const said = saidOnceGone(isListed(row) ? this.unlistedBy(sessionId) : [])(read!, origin);
    return said.left && this.bringsOpenWork(sessionId) ? { ...said, left: withUnsaidPart(said.left) } : said;
  }

  /** The decisions listed here that the list of the file holds no more, under any ID. */
  private unlistedBy(sessionId: string): ProjectDataRow[] {
    const [here, file] = (["local", "file"] as const).map((side) => this.listed(side, "session_decisions", sessionId));
    const stay = new Set([...file!, ...this.pairsOf(sessionId).map(({ local }) => local)].map(idOf));
    return this.withLeft(here!.filter((mine) => !stay.has(idOf(mine))));
  }

  /**
   * Whether the list of the file has more open work than the one here, once each item's own copies are merged. A step
   * the file holds no item for is open work too: the import adds its item (`planItemSets`).
   */
  private bringsOpenWork(sessionId: string): boolean {
    const [here, file] = (["local", "file"] as const).map((side) => this.listed(side, "outstanding_items", sessionId));
    const isOpen = (row: ProjectDataRow) => this.statesOf("outstanding_items", row, "file").includes("pending");
    const closedPlaces = new Set(file!.filter((row) => !isOpen(row)).map(({ position }) => Number(position)));
    const list = this.textsOf("outstanding_items", this.fileSessions.get(sessionId)!);
    const open = list?.filter((_, position) => !closedPlaces.has(position));
    return gainsOpenWork(
      here!.filter(({ status }) => status === "pending").map(({ text }) => String(text)),
      open ?? file!.filter(isOpen).map(({ text }) => String(text)),
    );
  }

  /** What a copy of a decision says is left, with each item under the ID that stands for it. */
  private leftOf(row: ProjectDataRow): ProjectDataRow[string] | undefined {
    const sessionId = String(row.session_id);
    if (!this.rules.stored.has(sessionId)) return row.left_json;
    const pairs = this.pairsOf(sessionId);
    if (row.left_json === undefined) {
      const same =
        this.copyOf(this.here, "session_decisions", row) ?? pairs.find(({ file }) => file.id === row.id)?.local;
      return same && this.leftOf(same);
    }
    const left = storedLeft(row.left_json);
    if (!left?.items.some((id) => id !== null && this.itemFor.has(id))) return row.left_json;
    return JSON.stringify({
      ...left,
      items: left.items.map((id) => (id === null ? id : (this.itemFor.get(id) ?? id))),
    });
  }

  /** Whether it is a rule, then each item that is left; the codes the page has words for stand after a tab. */
  private leftLines(row: ProjectDataRow): string[] {
    const left = storedLeft(row.left_json);
    if (!left) return ["\tunsaid"];
    const sessionId = String(row.session_id);
    const items = [this.here, this.file].flatMap((side) => side.outstanding_items.get(sessionId) ?? []);
    const texts = new Map(items.map((item) => [idOf(item), `  ${String(item.text)}`]));
    const lines = [...(left.rule ? ["\trule"] : []), ...left.items.map((id) => texts.get(String(id)) ?? "\tunsaid")];
    return lines.length > 0 ? lines : ["\tnothing_left"];
  }

  /** Why the group is left out where the newer copy of one of its decisions is. */
  private refusalAmong(
    decisions: readonly ProjectDataRow[],
    theirs: ReadonlyMap<string, ProjectDataRow>,
  ): Refusal | undefined {
    const verdicts = decisions.map((mine) => this.rules.verdictOf(mine, theirs.get(idOf(mine))!));
    return verdicts.flatMap((verdict) => ("take" in verdict && !verdict.take && refusedAs(verdict)) || [])[0];
  }

  /** Whether an answer or the order of a decision's own two copies tells which of them stays. */
  private isSettledAlone(here: ProjectDataRow, file: ProjectDataRow): boolean {
    const side = this.rules.sides.get(differenceKey("session_decisions", idOf(here)));
    if (side) return side !== "undecided";
    const standing = standingOf(String(file.vv), String(here.vv));
    return standing === "older" || (standing === "newer" && this.rules.takesNewer("session_decisions", file));
  }

  private settlePair(pair: Pair, { disposition, asked, taken }: PlannedSession, winner: ImportSide): void {
    const { table, local, file, apart } = pair;
    const answer = asked ? (taken ?? "undecided") : undefined;
    if (apart && answer) for (const row of [local, file]) this.answers.set(differenceKey(table, idOf(row)), answer);
    if (!["update", "skip", "keep"].includes(disposition)) return;
    const unreadable = table === "session_decisions" && this.hasUnreadableLeft(idOf(local));
    const settled = apart ? (taken ?? "local") : this.stillSaid(pair, winner);
    const stays = unreadable ? "local" : settled;
    if (apart && taken === stays) this.chosen.set(differenceKey(table, idOf(pair[taken])), taken);
    if (stays !== winner) this.swaps.set(idOf(pair[winner]), idOf(pair[stays]));
    if (stays === "file") this.followFile(table, idOf(local), idOf(file));
  }

  /** What names the row here now means the file's, which stands in its place. */
  private followFile(table: ListedTable, from: string, to: string): void {
    if (table === "session_decisions") this.followed.push({ from, to });
    else {
      this.itemFor.delete(to);
      this.itemFor.set(from, to);
    }
  }

  /** Of two rows whose lists say one state, the one that still says it; the smaller ID where both do. */
  private stillSaid({ table, local, file }: Pair, winner: ImportSide): ImportSide {
    const says = (row: ProjectDataRow) => {
      const [here, there] = this.statesOf(table, row, winner);
      const side = this.rules.sides.get(differenceKey(table, idOf(row)));
      return (side === "file" ? (there ?? here) : here) === KINDS[table].stateOf(row);
    };
    if (says(local) !== says(file)) return says(local) ? "local" : "file";
    return idOf(local) < idOf(file) ? "local" : "file";
  }

  private pairsOf(sessionId: string): readonly Pair[] {
    let pairs = this.pairs.get(sessionId);
    if (!pairs) {
      pairs = LISTED.flatMap((table) => this.pairsIn(table, sessionId));
      this.pairs.set(sessionId, pairs);
      for (const { table, local, file } of pairs)
        if (table === "outstanding_items") this.itemFor.set(idOf(file), idOf(local));
    }
    return pairs;
  }

  /** The k-th place of some words here with the k-th there, of those whose ID the other side does not list. */
  private pairsIn(table: ListedTable, sessionId: string): Pair[] {
    const [here, there] = [this.listedApart("local", table, sessionId), this.listedApart("file", table, sessionId)];
    if (!here || !there) return [];
    const alone = (rows: readonly ProjectDataRow[], others: readonly ProjectDataRow[]) => {
      const ids = new Set(others.map(idOf));
      return rowsBy(
        rows.filter((row) => !ids.has(idOf(row))),
        "text",
      );
    };
    const theirs = alone(there, here);
    return [...alone(here, there)].flatMap(([text, rows]) =>
      rows.flatMap((local, place) => {
        const file = theirs.get(text)?.[place];
        return file ? [this.pairOf(table, sessionId, { local, file })] : [];
      }),
    );
  }

  private pairOf(table: ListedTable, sessionId: string, { local, file }: Record<ImportSide, ProjectDataRow>): Pair {
    const { stateOf } = KINDS[table];
    const [ours, theirs] = [stateOf(local), stateOf(file)];
    const lost = (winner: ImportSide) =>
      ![local, file].some((row) => this.statesOf(table, row, winner).includes(stateOf(row)));
    const apart = ours !== theirs || this.winnersOf(sessionId).some(lost);
    // A decision nobody reviewed says no more than its Session does, and is not kept once it leaves the list.
    const held = this.copyOf(this.here, table, file);
    const nothingNew = (table === "session_decisions" && theirs === NO_REVIEW) || (!!held && covers(held, file));
    const known = nothingNew && covers(this.rules.stored.get(sessionId)!, this.fileSessions.get(sessionId)!);
    return { table, local, file, apart, known };
  }

  /** The sides whose list the import can leave: both where the counts of the Session do not tell. */
  private winnersOf(sessionId: string): ImportSide[] {
    const [here, file] = [this.rules.stored.get(sessionId)!, this.fileSessions.get(sessionId)!];
    if (covers(here, file)) return ["local"];
    if (!covers(file, here)) return ["local", "file"];
    return [this.rules.takesNewer("sessions", file) ? "file" : "local"];
  }

  /**
   * What a row says once its own two copies are merged and the list of `winner` stays; both, the one here first, where
   * a person is asked.
   */
  private statesOf(table: ListedTable, row: ProjectDataRow, winner: ImportSide): string[] {
    const { stateOf } = KINDS[table];
    const [here, file] = [this.copyOf(this.here, table, row), this.copyOf(this.file, table, row)];
    if (!here || !file) return [stateOf((here ?? file)!)];
    const read = importedForm(table, here).row;
    const states = [stateOf(read), stateOf(hydrateRow(file))];
    const [won, lost] = winner === "file" ? [file, here] : [here, file];
    if (table === "outstanding_items" && closedOnlyByList(closedCopy(lost), closedCopy(won)))
      return [states[winner === "file" ? 1 : 0]!];
    const standing = standingOf(String(file.vv), String(here.vv));
    if (standing === "newer") return [states[this.rules.takesNewer(table, file) ? 1 : 0]!];
    if (standing === "older") return [states[0]!];
    return states;
  }

  private copyOf(side: SameWords["here"], table: ListedTable, row: ProjectDataRow): ProjectDataRow | undefined {
    return side[table].get(String(row[KINDS[table].owner]))?.find(({ id }) => id === row.id);
  }

  /** The rows a side lists, where the other side does not list every one of them. */
  private listedApart(side: ImportSide, table: ListedTable, sessionId: string): ProjectDataRow[] | undefined {
    const [here, there] = [this.here[table].get(sessionId) ?? [], this.file[table].get(sessionId) ?? []];
    const [own, others] = side === "local" ? [here, there] : [there, here];
    const ids = new Set(others.filter(isListed).map(idOf));
    return own.every((row) => !isListed(row) || ids.has(idOf(row))) ? undefined : this.listed(side, table, sessionId);
  }

  /** The rows a side lists, in the words of today's rules. */
  private listed(side: ImportSide, table: ListedTable, sessionId: string): ProjectDataRow[] {
    const rows = inOrder((side === "local" ? this.here : this.file)[table].get(sessionId) ?? []);
    const session = (side === "local" ? this.rules.stored : this.fileSessions).get(sessionId)!;
    const list = this.textsOf(table, session);
    // A row past the list, as an older release or an edited file left it, is no item of it; a summary nobody can read
    // tells of none.
    const inList = (row: ProjectDataRow) => isListed(row) && (!list || Number(row.position) < list.length);
    if (side === "local") {
      const read = readAsStored(rows as Array<ProjectDataRow & PlacedRow>, isListed);
      return read.filter(inList).map((row) => importedForm(table, row).row);
    }
    const words = this.rules.lists.get(sessionId)?.[KINDS[table].section] ?? { before: list ?? [], after: list ?? [] };
    const read = projectedRows(rows.map(hydrateRow), words);
    return (table === "outstanding_items" && list ? withLeavingTimes(read, list) : read).filter(inList);
  }

  /** The list of a Session's summary; undefined where nobody can read it. */
  private textsOf(table: ListedTable, session: ProjectDataRow): string[] | undefined {
    return summaryList(hydrateRow(session).work_summary_json, KINDS[table].section);
  }

  /** The lines of a list, each with its row: the rows on the list tell them where its summary cannot be read. */
  private toldBy(table: ListedTable, session: ProjectDataRow, rows: readonly ProjectDataRow[]): ListLine[] {
    const listed = rows.filter(isListed);
    return (
      this.textsOf(table, session)?.map((text, place) => ({
        text,
        row: listed.find(({ position }) => Number(position) === place),
      })) ?? inOrder(listed).map((row) => ({ text: String(hydrateRow(row).text), row }))
    );
  }

  /** Each line a side lists, with who made it and what is left where only that differs, and the state where that does. */
  private linesOf(table: ListedTable, sessionId: string): Record<ImportSide, string | null> | undefined {
    const [ours, theirs] = [this.rules.stored.get(sessionId)!, this.fileSessions.get(sessionId)!];
    const pairs = this.pairsOf(sessionId).filter((pair) => pair.table === table && pair.apart);
    const listed = {
      local: this.withLeft(this.here[table].get(sessionId) ?? []),
      file: this.withLeft(this.file[table].get(sessionId) ?? []),
    };
    const told = { local: this.toldBy(table, ours, listed.local), file: this.toldBy(table, theirs, listed.file) };
    const words = (side: ImportSide) => JSON.stringify(told[side].map(({ text }) => text));
    const sameList = table === "session_decisions" && words("local") === words("file");
    const differs = (column: "origin" | "left_json") => {
      const says = (session: ProjectDataRow, side: ImportSide) =>
        JSON.stringify(listedDecisions(session, listed[side]).map((row) => row[column] ?? null));
      return sameList && says(ours, "local") !== says(theirs, "file");
    };
    const [remade, leftApart] = [differs("origin"), differs("left_json")];
    if (pairs.length === 0 && !remade && !leftApart) return undefined;
    const lines = (side: ImportSide) => {
      const line = ({ text, row }: ListLine) => {
        const pair = row && pairs.find((each) => each[side].id === row.id);
        const first = `${text}${remade && row ? `\t${String(row.origin)}` : ""}${pair ? stateLine(pair, hydrateRow(row)) : ""}`;
        return [first, ...(leftApart && row ? this.leftLines(row) : [])].join("\n");
      };
      return told[side].map(line).join("\n");
    };
    return { local: lines("local"), file: lines("file") };
  }
}
