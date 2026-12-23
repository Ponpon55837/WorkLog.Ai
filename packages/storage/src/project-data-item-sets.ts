import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { projectListRow, type OutstandingItemStatus, type ProjectDataRow } from "@work-intelligence/core";
import { projectDataExportTableColumns } from "@work-intelligence/schema";
import {
  applyMembership,
  closedByLeaving,
  listItemsOfSummary,
  membership,
  missingItemEventId,
  missingItemId,
  wellFormed,
  type MemberRow,
  type Placement,
} from "./outstanding-item-membership.js";
import { hydrateRow } from "./project-data-spill.js";
import type { SessionLists } from "./project-data-stored-lists.js";
import { redactJsonText } from "./secret-redaction.js";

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

interface PlannedSession {
  row: ProjectDataRow;
  disposition: string;
  category?: string;
}

const NON_BLOCKING = new Set(["content", "newer_content"]);
const STATUS_RANK: Record<OutstandingItemStatus, number> = { pending: 0, completed: 1, not_needed: 2 };

export function emptyItemSets(): ItemSetPlan {
  return {
    place: new Map(),
    local: [],
    create: [],
    unplanned: new Set(),
    writes: 0,
    retired: 0,
    overruled: new Map(),
    unfiled: new Set(),
  };
}

/** Listed rows of the winning side first, then by status, then by place: which rows stay when there are too many. */
function rankImported(left: SideItem, right: SideItem): number {
  return (
    Number(!left.winner) - Number(!right.winner) ||
    Number(left.retiredAt !== null) - Number(right.retiredAt !== null) ||
    STATUS_RANK[left.status] - STATUS_RANK[right.status] ||
    zipImported(left, right)
  );
}

function zipImported(left: SideItem, right: SideItem): number {
  return (
    Number(!left.winner) - Number(!right.winner) ||
    left.position - right.position ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

function summaryItems(row: { work_summary_json?: unknown } | undefined): string[] {
  const json = row?.work_summary_json;
  return typeof json === "string" ? listItemsOfSummary(json) : [];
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

/**
 * The file's rows of one Session with the words they are stored with. A row holding the item at its own place takes the
 * words of that item in the masked list; the rows left are read together, as one list, so words split across them are
 * found by the rules for words.
 */
function projectedRows(rows: readonly ProjectDataRow[], list: { before: string[]; after: string[] }): ProjectDataRow[] {
  const full = rows.map((row) => hydrateRow(row));
  const rest: Array<{ index: number; position: number; id: string; text: string }> = [];
  full.forEach((row, index) => {
    const position = Number(row.position);
    const text = String(row.text);
    const words = projectListRow(list.before, list.after, { position, text });
    if (words === undefined) rest.push({ index, position, id: String(row.id), text });
    else full[index] = { ...row, text: words };
  });
  if (rest.length > 0) {
    rest.sort((left, right) => left.position - right.position || (left.id < right.id ? -1 : 1));
    const masked = JSON.parse(redactJsonText(JSON.stringify(rest.map((row) => row.text))).value) as string[];
    rest.forEach(({ index }, k) => {
      full[index] = { ...full[index]!, text: masked[k]! };
    });
  }
  return full;
}

/** The rows of one Session from both sides, one per ID: the winning side's copy where it has one. */
function mergedRows(local: readonly LocalItem[], file: readonly ProjectDataRow[], fileWins: boolean): SideItem[] {
  const merged = new Map<string, SideItem>();
  const fromFile = file.map((row): SideItem => ({
    id: String(row.id),
    position: Number(row.position),
    // A file from before rows recorded leaving their list says nothing about it.
    retiredAt: typeof row.retired_at === "string" ? row.retired_at : null,
    text: String(row.text),
    status: row.status as OutstandingItemStatus,
    updatedAt: String(row.updated_at),
    createdAt: String(row.created_at),
    winner: fileWins,
    recorded: Object.hasOwn(row, "retired_at"),
  }));
  const fromHere = local.map((row): SideItem => ({ ...row, winner: !fileWins, recorded: true }));
  for (const row of fileWins ? [...fromFile, ...fromHere] : [...fromHere, ...fromFile]) {
    if (!merged.has(row.id)) merged.set(row.id, row);
  }
  return [...merged.values()];
}

function createdItem(session: ProjectDataRow, id: string, position: number, text: string) {
  const createdAt = String(session.created_at);
  const updatedAt = String(session.updated_at ?? session.created_at);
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

/**
 * The rows both sides hold whose losing copy was closed by leaving its list. A row of a file from before rows recorded
 * leaving reads as closed that way when it is not needed and the file's own list does not hold its words.
 */
function overruledCopies(
  local: readonly LocalItem[],
  file: readonly ProjectDataRow[],
  fileItems: readonly string[],
  fileWins: boolean,
): Array<[string, boolean]> {
  const here = new Map(local.map((row) => [row.id, row]));
  return file.flatMap((raw): Array<[string, boolean]> => {
    const row = hydrateRow(raw);
    const id = String(row.id);
    const mine = here.get(id);
    if (!mine) return [];
    const updatedAt = String(row.updated_at);
    const left = !Object.hasOwn(row, "retired_at") && !fileItems.includes(wellFormed(String(row.text)));
    const theirs = {
      status: String(row.status),
      retiredAt: left ? updatedAt : typeof row.retired_at === "string" ? row.retired_at : null,
      updatedAt,
    };
    // One copy on both sides has no loser, so the import neither writes nor keeps anything.
    if (mine.status === theirs.status && mine.updatedAt === theirs.updatedAt) return [];
    return closedByLeaving(fileWins ? mine : theirs) ? [[id, fileWins]] : [];
  });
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
  issueOf: (row: ProjectDataRow) => string | undefined,
): ItemSetPlan {
  const plan = emptyItemSets();
  /** The Session's row in the file when the import writes it, or null when the local one stays. */
  const sources = new Map<string, ProjectDataRow | null>();
  const fileSessions = new Map<string, ProjectDataRow>();
  /** Sessions one side holds in a newer version: its list won and the other's lost. */
  const decided = new Set<string>();
  for (const { row, disposition, category } of sessions) {
    const id = String(row.id);
    fileSessions.set(id, row);
    if (disposition === "add" || disposition === "update" || disposition === "keep") decided.add(id);
    if (disposition === "add" || disposition === "update") sources.set(id, row);
    else if (disposition === "skip" || disposition === "keep" || NON_BLOCKING.has(category ?? ""))
      sources.set(id, null);
    else plan.unplanned.add(id);
  }
  const importedBySession = grouped(importedRows, (row) => String(row.source_session_id));
  const sessionIds = JSON.stringify([...new Set([...sources.keys(), ...importedBySession.keys()])]);
  const localSessions = new Map(
    (
      db
        .prepare("SELECT id, work_summary_json FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
        .all(sessionIds) as Array<{ id: string; work_summary_json: string | null }>
    ).map((session) => [session.id, session]),
  );
  // Rows of a Session the file does not carry and this database has: the local Session stays.
  for (const id of importedBySession.keys()) {
    if (!fileSessions.has(id) && localSessions.has(id)) {
      sources.set(id, null);
      plan.unfiled.add(id);
    }
  }
  const localItems = db
    .prepare(
      `SELECT id, source_session_id AS sessionId, position, text, status, retired_at AS retiredAt,
              updated_at AS updatedAt, created_at AS createdAt FROM outstanding_items
       WHERE source_session_id IN (SELECT value FROM json_each(?)) ORDER BY source_session_id, position, id`,
    )
    .all(sessionIds) as unknown as LocalItem[];
  const localBySession = grouped(localItems, (row) => row.sessionId);
  const localOwners = new Map(
    (
      db
        .prepare("SELECT id, source_session_id FROM outstanding_items WHERE id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(importedRows.map((row) => String(row.id)))) as Array<{
        id: string;
        source_session_id: string;
      }>
    ).map((row) => [row.id, row.source_session_id]),
  );
  /** IDs an added row cannot take, read once when the first one is needed. */
  let used: Set<string> | undefined;

  for (const [sessionId, source] of sources) {
    // A row the import refuses takes no place, so it leaves no hole.
    const file = (importedBySession.get(sessionId) ?? []).filter((row) => {
      const owner = localOwners.get(String(row.id));
      return (owner === undefined || owner === sessionId) && issueOf({ ...row }) === undefined;
    });
    if (!source && file.length === 0) continue;
    const local = localBySession.get(sessionId) ?? [];
    const fileSession = fileSessions.get(sessionId);
    const fileItems = fileSession ? summaryItems(hydrateRow(fileSession)) : [];
    const list = lists.get(sessionId) ?? { before: fileItems, after: fileItems };
    const target = source ? fileItems : summaryItems(localSessions.get(sessionId));
    const { place, create } = membership(
      target,
      mergedRows(local, projectedRows(file, list), source !== null),
      rankImported,
      {
        proven: (row) => row.winner && row.recorded,
        // A time of the row's own, so both machines record the same one; a file without the column keeps the old one.
        retireAt: (row) => (row.recorded ? row.createdAt : row.updatedAt),
        zip: zipImported,
      },
    );
    if (decided.has(sessionId)) {
      for (const [id, fileWins] of overruledCopies(local, file, fileItems, source !== null)) {
        plan.overruled.set(id, fileWins);
      }
    }
    for (const [id, placement] of place) plan.place.set(id, placement);
    plan.local.push(local);
    for (const row of local) {
      const next = place.get(row.id)!;
      if (next.position === row.position && next.retiredAt === row.retiredAt && next.text === row.text) continue;
      plan.writes += 1;
      if (row.retiredAt === null && next.retiredAt !== null) plan.retired += 1;
    }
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

/** The local rows a preview's plan would rewrite, for its digest: a change since the preview makes it stale. */
export function itemSetsDigest(plan: ItemSetPlan): Array<[string, number, string | null, string]> {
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
  for (const local of plan.local) applyMembership(db, local, plan.place);
}
