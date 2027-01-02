import type { DatabaseSync } from "node:sqlite";
import {
  rankBy,
  type ProjectDataImportConflictCategory,
  type ProjectDataRow,
  type Read,
} from "@work-intelligence/core";
import { keepLostLeft } from "./decision-left.js";
import {
  applyMembership,
  byWinner,
  listItems,
  membership,
  projectedRows,
  readAsStored,
  STANDING,
  swapped,
  type PlacedRow,
  type Placement,
  type SideRow,
} from "./outstanding-item-membership.js";
import { listSideOf, type PlannedSession as SettledSession, type SameWords } from "./project-data-same-words.js";
import { staysReadable } from "./project-data-row-verdict.js";
import { hydrateRow } from "./project-data-spill.js";
import type { SessionLists } from "./project-data-stored-lists.js";
import type { ReplacedCell } from "./project-data-unreadable-cells.js";
import { DECISION_VERDICT_SQL, rowCarriesVerdict, verdictFirst } from "./session-decision-service.js";
import { mapRead, readSections, withoutWord } from "./stored-json.js";
import { isUnreadableSummary, listedWords } from "./summary-lists.js";
import { versionColumns, versionRank } from "./version-rank.js";

/**
 * A Session's decision rows stand for the decisions of one summary, so an import does not merge them row by row: the
 * rows of both machines are placed together (`membership`) on the decisions of the Session the import leaves. Where a
 * row stands is a function of that list and the rows, so both machines answer alike; which copy's review it holds is
 * still decided row by row.
 */
export interface DecisionSetPlan {
  /** Where each row of a planned Session that stays stands, the file's and the local one alike. */
  place: Map<string, Placement>;
  /** Each planned Session's local rows that stay, as they are now. */
  local: PlacedRow[][];
  /** Every local row of a planned Session: each is deleted or placed, so it holds no place against an imported row. */
  released: Set<string>;
  /** Rows of the file that must not be written: neither listed, retired nor reviewed. */
  keepIds: Set<string>;
  /** Rows both sides hold of a Session that is the file's: where the list gives them no place, the file's stands. */
  followUpdateIds: Set<string>;
  removeIds: string[];
  /** Local rows that leave their Session's list and stay: reviewed or retired, or more than a local list that stays has places for. */
  retiredIds: string[];
  /** Local rows deleted or whose place, listing or words change. */
  writes: number;
}

/** @internal test-only */
export interface SideDecision extends SideRow {
  /** Whether a review, Knowledge or an open request holds on to the row, on either side. */
  verdict: boolean;
  /** When either side's copy left its list, the winning side's first: a decision that left one is kept (#747). */
  left: string | null;
  local: boolean;
}

interface LocalDecision extends PlacedRow {
  sessionId: string;
  verdict: number;
}

export interface PlannedSession extends SettledSession {
  category?: ProjectDataImportConflictCategory;
}

export function emptyDecisionSets(): DecisionSetPlan {
  return {
    place: new Map(),
    local: [],
    released: new Set(),
    keepIds: new Set(),
    followUpdateIds: new Set(),
    removeIds: [],
    retiredIds: [],
    writes: 0,
  };
}

function grouped<T>(entries: readonly T[], key: (entry: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const group = groups.get(key(entry));
    if (group) group.push(entry);
    else groups.set(key(entry), [entry]);
  }
  return groups;
}

function fileRow(row: ProjectDataRow, fileWins: boolean): SideDecision {
  return {
    id: String(row.id),
    position: Number(row.position),
    retiredAt: typeof row.retired_at === "string" ? row.retired_at : null,
    text: String(row.text),
    verdict: rowCarriesVerdict(row as Parameters<typeof rowCarriesVerdict>[0]),
    left: typeof row.retired_at === "string" ? row.retired_at : null,
    winner: fileWins,
    local: false,
  };
}

function localRow({ id, position, retiredAt, text, verdict }: LocalDecision, fileWins: boolean): SideDecision {
  return {
    id,
    position,
    retiredAt,
    text,
    verdict: verdict !== 0,
    left: retiredAt,
    winner: !fileWins,
    local: true,
  };
}

/**
 * A row its own list has no place for, as an older release or an edited file left it, is of no list that lost: both
 * computers rank it with the rows of the list that stays, so both end with one row for the words.
 */
const ranked = (row: SideDecision, places: number): SideDecision =>
  row.retiredAt === null && row.position >= places ? { ...row, winner: true } : row;

/** The rows of one Session from both sides, one per ID: the winning side's copy, reviewed or left where either is. */
function mergedRows(ours: readonly SideDecision[], theirs: readonly SideDecision[], fileWins: boolean): SideDecision[] {
  const merged = new Map<string, SideDecision>();
  for (const row of fileWins ? [...theirs, ...ours] : [...ours, ...theirs]) {
    const taken = merged.get(row.id);
    if (!taken) merged.set(row.id, row);
    else {
      const [verdict, local] = [taken.verdict || row.verdict, taken.local || row.local];
      merged.set(row.id, { ...taken, verdict, local, left: taken.left ?? row.left });
    }
  }
  return [...merged.values()];
}

/** Which rows a list with fewer places than rows keeps: of those of one standing the reviewed ones, as any write does. */
const reviewedFirst = (left: SideDecision, right: SideDecision): number =>
  rankBy<SideRow>(...STANDING)(left, right) || verdictFirst(left, right) || byWinner(left, right);

/**
 * Where the merged rows of one Session stand on `target`, and which of them stay: a row listed there, one reviewed or
 * off its list before that this database holds or whose Session was `decided`, or, where the local list stays, a local
 * row that list has no place for: e(w) = max(0, local rows of the words w - places of w), the reviewed rows placed first. So a local row goes
 * from its own list only when a row of the file takes its place. With `listUnread`, `target` is the rows of a summary
 * nobody can read, which gives up no decision, so every local row stays. Who stays is settled first, so a row that goes takes no
 * place behind the list. Undefined when a place of the list has no row. @internal test-only
 */
export function placeDecisions(
  target: readonly string[],
  rows: readonly SideDecision[],
  {
    fileWins,
    decided,
    leftAt,
    listUnread = false,
  }: { fileWins: boolean; decided: boolean; leftAt: string; listUnread?: boolean },
): { place: Map<string, Placement>; stays: SideDecision[] } | undefined {
  const options = { zip: byWinner, retireAt: (row: SideDecision) => row.left ?? leftAt };
  const first = membership(target, rows, reviewedFirst, options);
  if (first.create.length > 0) return undefined;
  const ownRows = fileWins ? [] : rows.filter((row) => row.local);
  const own = membership(target, ownRows, reviewedFirst, options).place;
  const stays = rows.filter(
    (row) =>
      first.place.get(row.id)!.retiredAt === null ||
      (listUnread && row.local) ||
      ((row.verdict || row.left !== null) && (decided || row.local)) ||
      typeof own.get(row.id)?.retiredAt === "string",
  );
  return { place: membership(target, stays, reviewedFirst, options).place, stays };
}

/**
 * Whether the local copy of a file's row stands where the file has it. Where the local Session stays and this holds for
 * every row of the file, the rows of both sides are the local ones (F ⊆ L ⟹ F ∪ L = L): there is nothing to place, also
 * where they and the summary do not agree, as after the import of a file in which they did not.
 */
function standsAlike(theirs: PlacedRow, ours: PlacedRow | undefined): boolean {
  return (
    ours !== undefined &&
    theirs.position === ours.position &&
    theirs.retiredAt === ours.retiredAt &&
    theirs.text === ours.text
  );
}

/** The listed decisions of a Session row's summary; absent where it holds none of its sections. */
function decisionsOf(session: ProjectDataRow): Read<string[]> {
  const json = session.work_summary_json;
  return mapRead(readSections(typeof json === "string" ? json : null), (sections) => listItems(sections.decisions));
}

/** The list of the side whose summary stays (`summary-lists.ts`); undefined where it has no summary. */
function targetOf(session: ProjectDataRow, rows: readonly PlacedRow[]): string[] | undefined {
  const listed = decisionsOf(session);
  if (listed.kind === "unreadable") return listedWords(rows);
  return listed.kind === "value" ? listed.value : undefined;
}

/** A summary that is not there or cannot be read leaves no row without a place. */
function placesOf(session: ProjectDataRow): number {
  const listed = decisionsOf(session);
  return listed.kind === "value" ? listed.value.length : Infinity;
}

interface PlacedSession {
  row: ProjectDataRow;
  fileWins: boolean;
  /** Whether one version of the Session won: false where the two conflict and the local one stays. */
  decided: boolean;
}

/** The Sessions whose decisions are placed: those the import updates, and those that stay while the file has rows of them. */
function placedSessions(
  sessions: readonly PlannedSession[],
  fileRows: ReadonlyMap<string, readonly ProjectDataRow[]>,
): Map<string, PlacedSession> {
  const placed = new Map<string, PlacedSession>();
  for (const session of sessions) {
    const { row, disposition } = session;
    const id = String(row.id);
    const written = disposition === "update";
    const fileWins = listSideOf(session) === "file";
    // A conflicting or undecided Session stays local but no version of it lost: the file's rows off its list are not taken in.
    const decided = written || disposition === "skip" || disposition === "keep";
    if ((decided || staysReadable(session)) && (fileWins || fileRows.has(id))) {
      placed.set(id, { row: session.copies?.sent ?? row, fileWins, decided });
    }
  }
  return placed;
}

/**
 * Plans the decisions of every Session the import updates, and of every Session that stays local while the file holds
 * rows of it. A Session with a list place no row can take is left to the row-by-row planning. O(m log m) for m rows.
 */
export function planDecisionSets(
  db: DatabaseSync,
  importedRows: readonly ProjectDataRow[],
  sessions: readonly PlannedSession[],
  lists: SessionLists,
  swaps: ReadonlyMap<string, string>,
  issueOf: (row: ProjectDataRow) => string | undefined,
): DecisionSetPlan {
  const plan = emptyDecisionSets();
  const fileRows = grouped(importedRows, (row) => String(row.session_id));
  const candidates = placedSessions(sessions, fileRows);
  if (candidates.size === 0) return plan;

  const sessionIds = JSON.stringify([...candidates.keys()]);
  const localSessions = new Map(
    (
      db
        .prepare(
          `SELECT id, work_summary_json, ${versionColumns("sessions").join(", ")} FROM sessions
           WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(sessionIds) as ProjectDataRow[]
    ).map((session) => [String(session.id), session]),
  );
  const localBySession = grouped(
    db
      .prepare(
        `SELECT d.id, d.session_id AS sessionId, d.position, d.text, d.retired_at AS retiredAt,
                ${DECISION_VERDICT_SQL("d")} AS verdict
         FROM session_decisions d
         WHERE d.session_id IN (SELECT value FROM json_each(?)) ORDER BY d.position ASC, d.id ASC`,
      )
      .all(sessionIds) as unknown as LocalDecision[],
    (row) => row.sessionId,
  );
  const owners = new Map(
    (
      db
        .prepare("SELECT id, session_id FROM session_decisions WHERE id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(importedRows.map((row) => String(row.id)))) as Array<{ id: string; session_id: string }>
    ).map((row) => [row.id, row.session_id]),
  );

  for (const [sessionId, { row, fileWins, decided }] of candidates) {
    const here = localSessions.get(sessionId);
    if (!here) continue;
    const fromFile = hydrateRow(row);
    const fileList = withoutWord(decisionsOf(fromFile), "beside") ?? [];
    // A row the import refuses takes no place. The rest take the words the import gives the file's summary.
    const file = projectedRows(
      (fileRows.get(sessionId) ?? [])
        .filter(
          (entry) => (owners.get(String(entry.id)) ?? sessionId) === sessionId && issueOf({ ...entry }) === undefined,
        )
        .map((entry) => hydrateRow(entry)),
      lists.get(sessionId)?.decisions ?? { before: fileList, after: fileList },
    ).map((entry) => fileRow(entry, fileWins));
    const local = localBySession.get(sessionId) ?? [];
    // What is compared with the file reads the local rows under today's rules (`readLocal`), as the file's rows are read;
    // what is compared with the stored rows takes them as they are stored (`local`).
    const readLocal = readAsStored(local, (entry) => entry.retiredAt === null);
    const localById = new Map(readLocal.map((decision) => [decision.id, decision]));
    for (const { id } of file) {
      if (fileWins && localById.has(id)) plan.followUpdateIds.add(id);
    }
    if (!fileWins && file.every((entry) => standsAlike(entry, localById.get(entry.id)))) continue;
    const [winner, listed] = fileWins ? [fromFile, file] : [here, local];
    const target = targetOf(winner, listed);
    if (!target) continue;
    const ours = (fileWins ? readLocal : local).map((entry) => ranked(localRow(entry, fileWins), placesOf(here)));
    const theirs = file.map((entry) => ranked(entry, placesOf(fromFile)));
    const rows = swapped(mergedRows(ours, theirs, fileWins), swaps);
    // A time of the winning version, so both machines record the same one.
    const leftAt = new Date(versionRank("sessions", winner)!).toISOString();
    const placed = placeDecisions(target, rows, {
      fileWins,
      decided,
      leftAt,
      listUnread: isUnreadableSummary(winner.work_summary_json),
    });
    if (!placed) continue;
    const { place } = placed;
    for (const [id, placement] of place) plan.place.set(id, placement);
    for (const { id } of rows) if (!place.has(id)) plan.keepIds.add(id);

    const kept = local.filter((decision) => place.has(decision.id));
    const deleted = readLocal.filter((decision) => !place.has(decision.id));
    plan.local.push(kept);
    for (const { id } of local) plan.released.add(id);
    plan.removeIds.push(...deleted.map((decision) => decision.id));
    plan.writes += deleted.length;
    for (const decision of kept) {
      const next = place.get(decision.id)!;
      if (next.retiredAt === null || decision.retiredAt !== null) {
        if (next.position === decision.position && next.retiredAt === decision.retiredAt && next.text === decision.text)
          continue;
      } else {
        plan.retiredIds.push(decision.id);
      }
      plan.writes += 1;
    }
  }
  return plan;
}

/**
 * Keeps what was left of each decision this import removes or writes anew, where nobody can read it. Those of `kept`
 * are already in the history, as texts that an imported row replaces.
 */
function keepLeftOf(db: DatabaseSync, ids: readonly string[], kept: ReadonlySet<string>, at: string): void {
  const rows = db
    .prepare("SELECT session_id, left_json FROM session_decisions WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids.filter((id) => !kept.has(id)))) as Array<{ session_id: string; left_json: string | null }>;
  for (const row of rows) keepLostLeft(db, row.session_id, [row], "import", at);
}

/** Deletes and moves before the imported rows are written, so every place an imported row takes is free. */
export function applyDecisionSets(
  db: DatabaseSync,
  plan: DecisionSetPlan,
  sameWords: SameWords,
  keptCells: readonly ReplacedCell[],
  at: string,
): void {
  const remade = sameWords.remade();
  const keptLeft = keptCells.flatMap(({ table, row }) => (table === "session_decisions" ? [String(row.id)] : []));
  keepLeftOf(db, [...plan.removeIds, ...remade.map((row) => String(row.id))], new Set(keptLeft), at);
  const move = db.prepare(
    "UPDATE OR IGNORE attention_preferences SET source_id = ? WHERE kind = 'decision' AND source_id = ?",
  );
  for (const { from, to } of sameWords.followed) move.run(to, from);
  if (plan.removeIds.length > 0) {
    db.prepare("DELETE FROM session_decisions WHERE id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(plan.removeIds),
    );
  }
  for (const local of plan.local) applyMembership(db, "session_decisions", local, plan.place);
  const decide = db.prepare("UPDATE session_decisions SET origin = ?, review_status = ?, left_json = ? WHERE id = ?");
  for (const { id, origin, review_status: status, left_json: left } of remade) decide.run(origin!, status!, left!, id!);
}
