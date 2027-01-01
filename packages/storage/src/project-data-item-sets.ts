import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OutstandingItemStatus, ProjectDataRow } from "@work-intelligence/core";
import { projectDataExportTableColumns } from "@work-intelligence/schema";
import {
  applyMembership,
  byWinner,
  closedByLeaving,
  closedOnlyByList,
  membership,
  missingItemEventId,
  missingItemId,
  projectedRows,
  readAsStored,
  swapped,
  withLeavingTimes,
  type MemberRow,
  type PlacedRow,
  type Placement,
} from "./outstanding-item-membership.js";
import type { PlannedSession } from "./project-data-decision-sets.js";
import { listSideOf } from "./project-data-same-words.js";
import { hydrateRow } from "./project-data-spill.js";
import { staysReadable } from "./project-data-row-verdict.js";
import type { SessionLists } from "./project-data-stored-lists.js";
import { listedWords, summaryList } from "./summary-lists.js";
import { versionRank } from "./version-rank.js";

/**
 * A Session's item rows stand for one list, so an import does not merge them row by row: the rows of both machines are
 * placed together on the list of the Session the import leaves (`membership`).
 */
export interface ItemSetPlan {
  /** Where each row of a planned Session stands, the file's and the local one alike. */
  place: Map<string, Placement>;
  /** Each planned Session's local rows, as they are now. */
  local: MemberRow[][];
  /** A pending row and its creation event for each item of an imported list that neither machine has a row for. */
  create: Array<{ row: ProjectDataRow; event: ProjectDataRow }>;
  /** Sessions the file holds and the import cannot write: their items are left alone. */
  unplanned: Set<string>;
  /** Local rows whose place, listing or words change. */
  writes: number;
  /** Among them, the rows that leave their list. */
  retired: number;
  /**
   * Rows whose copy on the side that lost the Session was closed by leaving that side's list: the list that closed it
   * lost, so the row takes the status of the other copy. True when that other copy is the file's.
   */
  overruled: Map<string, boolean>;
  /** Items both sides hold that leave the list, where the two copies differ: when the file's copy left. */
  leftInFile: Map<string, string>;
  /** The local rows closed by leaving that somebody chose to keep so, with the time of that choice. */
  keptClosed: Map<string, string>;
  /** The event of each choice to keep an item closed, whichever side's copy it is (`keptClosedEvent`). */
  choices: ProjectDataRow[];
  /** Local Sessions whose list places rows of a file that does not carry them: the preview holds to their version. */
  unfiled: Set<string>;
}

interface LocalItem extends MemberRow {
  sessionId: string;
  updatedAt: string;
  createdAt: string;
}

interface SideItem extends MemberRow {
  updatedAt: string;
  createdAt: string;
  /** Whether this side won the Session, and whether its own row says where it stands in the list. */
  winner: boolean;
  recorded: boolean;
}

export function emptyItemSets(): ItemSetPlan {
  return {
    place: new Map(),
    local: [],
    create: [],
    unplanned: new Set(),
    writes: 0,
    retired: 0,
    overruled: new Map(),
    leftInFile: new Map(),
    keptClosed: new Map(),
    choices: [],
    unfiled: new Set(),
  };
}

/** The items of a Session's summary; undefined where nobody can read it. */
const summaryItems = (row: { work_summary_json?: unknown } | undefined): string[] | undefined =>
  summaryList(row?.work_summary_json, "nextSteps");

/** The list of the side whose summary stays (`summary-lists.ts`). */
const targetOf = (session: ProjectDataRow | undefined, rows: readonly PlacedRow[]): string[] =>
  summaryItems(session) ?? listedWords(rows);

function grouped<T>(entries: readonly T[], key: (entry: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const group = groups.get(key(entry));
    if (group) group.push(entry);
    else groups.set(key(entry), [entry]);
  }
  return groups;
}

/** The file's rows of one Session; its list, where it can be read, says which of them left it where they do not. */
function fileSide(file: readonly ProjectDataRow[], list: string[] | undefined, fileWins: boolean): SideItem[] {
  return (list ? withLeavingTimes(file, list) : file).map((row, index): SideItem => ({
    id: String(row.id),
    position: Number(row.position),
    retiredAt: typeof row.retired_at === "string" ? row.retired_at : null,
    text: String(row.text),
    status: row.status as OutstandingItemStatus,
    updatedAt: String(row.updated_at),
    createdAt: String(row.created_at),
    winner: fileWins,
    recorded: Object.hasOwn(file[index]!, "retired_at"),
  }));
}

/** The rows of one Session from both sides, one per ID: the winning side's copy where it has one. */
function mergedRows(local: readonly LocalItem[], fromFile: readonly SideItem[], fileWins: boolean): SideItem[] {
  const merged = new Map<string, SideItem>();
  // A file that wins gives its own list, in the words of today's rules, so the local rows are read the same way. Where
  // the local list stays, they are matched with it, stored text with stored text.
  const read = fileWins ? readAsStored(local, (row) => row.retiredAt === null) : local;
  const fromHere = read.map((row): SideItem => ({ ...row, winner: !fileWins, recorded: true }));
  for (const row of fileWins ? [...fromFile, ...fromHere] : [...fromHere, ...fromFile]) {
    if (!merged.has(row.id)) merged.set(row.id, row);
  }
  return [...merged.values()];
}

/** Where nobody's list lost, a copy closed by leaving a list that is not the one here does not close an item it has. */
const keptHere = (placement: Placement, fileWins: boolean): boolean => !fileWins && placement.retiredAt === null;

/**
 * The items both sides hold. When a copy left its list is part of that copy, as its status and `updated_at` are: the
 * membership rules only say whether the item is listed. Two copies of one write are one copy, closed by leaving when
 * either says so. Where the Session is `decided`, a losing copy closed by leaving has no say, unless both copies are.
 */
function settleShared(
  plan: ItemSetPlan,
  place: Map<string, Placement>,
  local: readonly LocalItem[],
  file: readonly SideItem[],
  fileWins: boolean,
  decided: boolean,
): void {
  const here = new Map(local.map((row) => [row.id, row]));
  for (const theirs of file) {
    const mine = here.get(theirs.id);
    if (!mine) continue;
    const same = mine.status === theirs.status && mine.updatedAt === theirs.updatedAt;
    const placement = place.get(mine.id)!;
    const onlyLeft = fileWins ? closedOnlyByList(mine, theirs) : closedOnlyByList(theirs, mine);
    if (!same && (decided || keptHere(placement, fileWins)) && onlyLeft) {
      plan.overruled.set(mine.id, fileWins);
    }
    if (placement.retiredAt === null) continue;
    if (!same) {
      place.set(mine.id, { ...placement, retiredAt: mine.retiredAt ?? mine.createdAt });
      plan.leftInFile.set(mine.id, theirs.retiredAt ?? theirs.createdAt);
    } else if (closedByLeaving(mine) || closedByLeaving(theirs)) {
      place.set(mine.id, { ...placement, retiredAt: mine.updatedAt });
    }
  }
}

function createdItem(session: ProjectDataRow, id: string, position: number, text: string) {
  const createdAt = String(session.created_at);
  // The version of the Session, so both computers date the same item alike whatever was linked to it since.
  const updatedAt = new Date(versionRank("sessions", session)!).toISOString();
  const empty = (table: "outstanding_items" | "outstanding_item_events") =>
    Object.fromEntries(projectDataExportTableColumns[table].map((column) => [column, null]));
  return {
    row: {
      ...empty("outstanding_items"),
      id,
      source_session_id: String(session.id),
      project_id: String(session.project_id),
      position,
      text,
      status: "pending",
      created_at: createdAt,
      updated_at: updatedAt,
      // Every computer adds it from this version of the Session, so none of them counts as having changed it.
      vv: session.vv ?? "{}",
    } as ProjectDataRow,
    event: {
      ...empty("outstanding_item_events"),
      id: missingItemEventId(id),
      item_id: id,
      project_id: String(session.project_id),
      to_status: "pending",
      source: "migration",
      created_at: updatedAt,
    } as ProjectDataRow,
  };
}

/** The Sessions whose items are placed, and what the file says of each. */
interface PlacedSessions {
  /** The Session's row in the file when the import writes it, or null when the local one stays. */
  sources: Map<string, ProjectDataRow | null>;
  fileSessions: Map<string, ProjectDataRow>;
  /** Sessions one side holds in a newer version: its list won and the other's lost. */
  decided: Set<string>;
  localSessions: ReadonlyMap<string, { id: string; work_summary_json: string | null }>;
}

const DECIDED: ReadonlySet<PlannedSession["disposition"]> = new Set(["add", "update", "keep"]);

/** The file's row where its list is written, null where the local one stays, undefined where neither is known. */
function sourceOf(session: PlannedSession): ProjectDataRow | null | undefined {
  const { row, disposition } = session;
  if (disposition === "add") return row;
  if (disposition === "update") return listSideOf(session) === "file" ? row : null;
  return disposition === "skip" || disposition === "keep" || staysReadable(session) ? null : undefined;
}

function placedSessions(
  db: DatabaseSync,
  sessions: readonly PlannedSession[],
  itemSessions: readonly string[],
  plan: ItemSetPlan,
): PlacedSessions {
  const sources = new Map<string, ProjectDataRow | null>();
  const fileSessions = new Map<string, ProjectDataRow>();
  const decided = new Set<string>();
  for (const session of sessions) {
    const id = String(session.row.id);
    fileSessions.set(id, session.copies?.sent ?? session.row);
    if (DECIDED.has(session.disposition)) decided.add(id);
    const source = sourceOf(session);
    if (source === undefined) plan.unplanned.add(id);
    else sources.set(id, source);
  }
  const localSessions = new Map(
    (
      db
        .prepare("SELECT id, work_summary_json FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(itemSessions)) as Array<{ id: string; work_summary_json: string | null }>
    ).map((session) => [session.id, session]),
  );
  // Rows of a Session the file does not carry and this database has: the local Session stays.
  for (const id of itemSessions) {
    if (!fileSessions.has(id) && localSessions.has(id)) {
      sources.set(id, null);
      plan.unfiled.add(id);
    }
  }
  return { sources, fileSessions, decided, localSessions };
}

/** The local items of the Sessions, and the Session of each item here that the file names. */
function localItemsOf(
  db: DatabaseSync,
  sessionIds: Iterable<string>,
  importedRows: readonly ProjectDataRow[],
): { bySession: Map<string, LocalItem[]>; owners: Map<string, string> } {
  const items = db
    .prepare(
      `SELECT id, source_session_id AS sessionId, position, text, status, retired_at AS retiredAt,
              updated_at AS updatedAt, created_at AS createdAt FROM outstanding_items
       WHERE source_session_id IN (SELECT value FROM json_each(?)) ORDER BY source_session_id, position, id`,
    )
    .all(JSON.stringify([...new Set(sessionIds)])) as unknown as LocalItem[];
  const owners = db
    .prepare("SELECT id, source_session_id FROM outstanding_items WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(importedRows.map((row) => String(row.id)))) as Array<{
    id: string;
    source_session_id: string;
  }>;
  return {
    bySession: grouped(items, (row) => row.sessionId),
    owners: new Map(owners.map((row) => [row.id, row.source_session_id])),
  };
}

/** Adds the placed rows of one Session to the plan, and counts the local ones it changes. */
function addPlaces(plan: ItemSetPlan, place: ReadonlyMap<string, Placement>, local: LocalItem[]): void {
  for (const [id, placement] of place) plan.place.set(id, placement);
  plan.local.push(local);
  for (const row of local) {
    const next = place.get(row.id)!;
    if (next.position === row.position && next.retiredAt === row.retiredAt && next.text === row.text) continue;
    plan.writes += 1;
    if (row.retiredAt === null && next.retiredAt !== null) plan.retired += 1;
  }
}

/**
 * Plans the items of every Session the import writes, and of every Session that stays local while the file holds rows of
 * it. The file's rows lose to the local ones when the Session stays, and win when it is added or updated.
 */
export function planItemSets(
  db: DatabaseSync,
  importedRows: readonly ProjectDataRow[],
  sessions: readonly PlannedSession[],
  lists: SessionLists,
  swaps: ReadonlyMap<string, string>,
  issueOf: (row: ProjectDataRow) => string | undefined,
): ItemSetPlan {
  const plan = emptyItemSets();
  const importedBySession = grouped(importedRows, (row) => String(row.source_session_id));
  const itemSessions = [...importedBySession.keys()];
  const { sources, fileSessions, decided, localSessions } = placedSessions(db, sessions, itemSessions, plan);
  // A Session that stays and has no row in the file is not planned below, so nothing of it is read.
  const written = [...sources].flatMap(([id, row]) => (row ? [id] : []));
  const { bySession: localBySession, owners } = localItemsOf(db, [...written, ...itemSessions], importedRows);
  /** IDs an added row cannot take, read once when the first one is needed. */
  let used: Set<string> | undefined;

  for (const [sessionId, source] of sources) {
    // A row the import refuses takes no place, so it leaves no hole.
    const file = (importedBySession.get(sessionId) ?? []).filter((row) => {
      const owner = owners.get(String(row.id));
      return (owner === undefined || owner === sessionId) && issueOf({ ...row }) === undefined;
    });
    if (!source && file.length === 0) continue;
    const local = localBySession.get(sessionId) ?? [];
    const stored = fileSessions.get(sessionId);
    const fileSession = stored && hydrateRow(stored);
    const fileItems = summaryItems(fileSession);
    const fileList = fileItems ?? [];
    const list = lists.get(sessionId)?.nextSteps ?? { before: fileList, after: fileList };
    const theirs = fileSide(
      projectedRows(
        file.map((row) => hydrateRow(row)),
        list,
      ),
      fileSession && fileItems,
      source !== null,
    );
    const target = source ? targetOf(fileSession, theirs) : targetOf(localSessions.get(sessionId), local);
    const { place, create } = membership(target, swapped(mergedRows(local, theirs, source !== null), swaps), byWinner, {
      proven: (row) => row.winner && row.recorded,
      // A time of the row's own, so both machines record the same one.
      retireAt: (row) => row.createdAt,
      zip: byWinner,
    });
    settleShared(plan, place, local, theirs, source !== null, decided.has(sessionId));
    addPlaces(plan, place, local);
    if (!source) continue;
    const session = hydrateRow(source);
    for (const { position, text } of create) {
      used ??= new Set([
        ...importedRows.map((row) => String(row.id)),
        ...(db.prepare("SELECT id FROM outstanding_items").all() as Array<{ id: string }>).map((row) => row.id),
      ]);
      const id = missingItemId(sessionId, position, used);
      used.add(id);
      plan.create.push(createdItem(session, id, position, text));
    }
  }
  return plan;
}

/** The local item or decision rows a preview's plan would rewrite, for its digest: a change since the preview makes it stale. */
export function itemSetsDigest(plan: {
  local: ReadonlyArray<readonly PlacedRow[]>;
  place: ReadonlyMap<string, Placement>;
}): Array<[string, number, string | null, string]> {
  return plan.local
    .flat()
    .flatMap((row): Array<[string, number, string | null, string]> => {
      const next = plan.place.get(row.id)!;
      if (next.position === row.position && next.retiredAt === row.retiredAt && next.text === row.text) return [];
      return [[row.id, next.position, next.retiredAt, createHash("sha256").update(next.text).digest("hex")]];
    })
    .sort(([left], [right]) => (left < right ? -1 : 1));
}

/** Places the local rows before the imported ones are written, so every place an imported row takes is free. */
export function applyItemSets(db: DatabaseSync, plan: ItemSetPlan): void {
  for (const local of plan.local) applyMembership(db, "outstanding_items", local, plan.place);
  const keep = db.prepare("UPDATE outstanding_items SET updated_at = ? WHERE id = ?");
  for (const [id, at] of plan.keptClosed) keep.run(at, id);
}
