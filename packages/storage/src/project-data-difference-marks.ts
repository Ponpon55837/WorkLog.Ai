import type { DatabaseSync } from "node:sqlite";
import {
  SHORT_ID_MINIMUM,
  type ImportDifferenceRow,
  type ImportDifferenceTie,
  type ImportLinkCopy,
  type ImportRecordMark,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import { differenceName } from "./project-data-difference-fields.js";
import { differenceKey, type ImportDifference } from "./project-data-differences.js";
import { rowsByIds } from "./project-data-export.js";
import { hydrateRow } from "./project-data-spill.js";
import { linkRowOf } from "./session-link-merge.js";

/** What a difference's row says of which records it is about. */
export type DifferenceIdentity = Pick<ImportDifferenceRow, "mark" | "link">;

/** The time that tells records of one name apart; `null`: that of the Session the record belongs to. */
const TIME_COLUMNS: Readonly<Record<Exclude<VersionedTable, "session_links">, string | null>> = {
  sessions: "completed_at",
  evidence: "captured_at",
  knowledge: "created_at",
  session_decisions: null,
  knowledge_pages: "created_at",
  session_diagrams: "created_at",
  knowledge_candidates: "created_at",
  outstanding_items: "created_at",
};

/** A record a person is shown by name; `key` is `differenceKey`, by the id it has here. */
interface Named {
  key: string;
  table: VersionedTable;
  id: string;
  name: string;
  time: string | null;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

const minuteOf = (time: string | null): string => {
  const at = Date.parse(time ?? "");
  return Number.isNaN(at) ? "" : new Date(at).toISOString().slice(0, 16);
};

function sharedStart(left: string, right: string): number {
  let length = 0;
  while (length < left.length && left[length] === right[length]) length += 1;
  return length;
}

/**
 * mark(r) = (time(r), shortId(r)), shortId only in a group G of two records or more of one name and one minute: the
 * first L characters of the id, L = max(SHORT_ID_MINIMUM, 1 + max over G of the longest start two ids share), which
 * neighbours in sorted order have. A record is counted once by its id, and records of two kinds are told apart by their kind. O(n log n).
 */
function marksOf(records: readonly Named[]): Map<string, ImportRecordMark> {
  const groups = new Map<string, Map<string, string>>();
  const marks = new Map<string, ImportRecordMark>();
  for (const { key, table, id, name, time } of records) {
    marks.set(key, { time });
    const alike = JSON.stringify([table, name, minuteOf(time)]);
    groups.set(alike, (groups.get(alike) ?? new Map()).set(id, key));
  }
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const ids = [...group.keys()].sort();
    const length = Math.max(SHORT_ID_MINIMUM, ...ids.slice(1).map((id, index) => 1 + sharedStart(ids[index]!, id)));
    for (const [id, key] of group) marks.set(key, { ...marks.get(key)!, shortId: id.slice(0, length) });
  }
  return marks;
}

/** The Sessions the differences name or take a time from, as they are stored here: one statement. */
function sessionsNamedBy(db: DatabaseSync, differences: readonly ImportDifference[]): Map<string, Named> {
  const ids = differences.flatMap(({ table, local }) => {
    if (table === "session_links") return [String(local.session_id), String(local.related_session_id)];
    return TIME_COLUMNS[table] === null ? [String(local.session_id)] : [];
  });
  return new Map(
    (ids.length > 0 ? rowsByIds(db, "sessions", "id", [...new Set(ids)]) : []).map((row) => {
      const id = String(row.id);
      const named = { key: differenceKey("sessions", id), table: "sessions" as const, id };
      return [id, { ...named, name: String(row.title), time: String(row.completed_at) }];
    }),
  );
}

function namedRecord({ table, local }: ImportDifference, sessions: ReadonlyMap<string, Named>): Named[] {
  if (table === "session_links") {
    return [local.session_id, local.related_session_id].map((id) => sessions.get(String(id))!);
  }
  const column = TIME_COLUMNS[table];
  const time = column === null ? sessions.get(String(local.session_id))!.time : textOrNull(local[column]);
  const id = String(local.id);
  return [{ key: differenceKey(table, id), table, id, name: differenceName(table, hydrateRow(local)), time }];
}

/**
 * The identity of each difference, in their order, judged over all of them so that a record is marked alike on every
 * page and in both copies, by what is stored here. The two copies of a link are of one pair that has a row here, so
 * every end is a Session of this database.
 */
export function identifyDifferences(db: DatabaseSync, differences: readonly ImportDifference[]): DifferenceIdentity[] {
  const sessions = sessionsNamedBy(db, differences);
  const marks = marksOf(differences.flatMap((difference) => namedRecord(difference, sessions)));
  const end = (id: string) => ({ id, title: sessions.get(id)!.name, ...marks.get(differenceKey("sessions", id))! });
  const copyOf = (row: ProjectDataRow): ImportLinkCopy => {
    const link = linkRowOf(row);
    return {
      from: end(link.session_id),
      to: end(link.related_session_id),
      relation: link.relation,
      removed: link.removed_at !== null,
    };
  };
  return differences.map(({ table, local, file }) =>
    table === "session_links"
      ? { link: { local: copyOf(local), file: copyOf(file) } }
      : { mark: marks.get(differenceKey(table, String(local.id)))! },
  );
}

/** The ties with each record to be answered marked as its own row is. */
export function markedTies(
  ties: readonly ImportDifferenceTie[],
  differences: readonly ImportDifference[],
  identities: readonly DifferenceIdentity[],
): ImportDifferenceTie[] {
  const marks = new Map(differences.map(({ table, id }, index) => [differenceKey(table, id), identities[index]!.mark]));
  return ties.map(({ waiting, on }) => ({
    waiting,
    on: on.map((record) => {
      const mark = marks.get(differenceKey(record.table, record.id));
      return { ...record, ...(mark && { mark }) };
    }),
  }));
}
