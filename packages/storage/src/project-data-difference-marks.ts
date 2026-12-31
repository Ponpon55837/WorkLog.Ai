import type { DatabaseSync } from "node:sqlite";
import type { ImportDifferenceRow, ImportLinkCopy, ImportRecordMark, ProjectDataRow } from "@work-intelligence/core";
import type { ImportDifference } from "./project-data-differences.js";
import { rowsByIds } from "./project-data-export.js";
import { linkRowOf } from "./session-link-merge.js";

/** What a difference's row says of which records it is about. */
export type DifferenceIdentity = Pick<ImportDifferenceRow, "link">;

/** A record a person is shown by name. */
interface Named {
  id: string;
  name: string;
  time: string | null;
}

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
 * first L characters of the id, L = 1 + max over G of the longest start two ids share, which neighbours in sorted order
 * have. A record is counted once by its id. O(n log n).
 */
function marksOf(records: readonly Named[]): Map<string, ImportRecordMark> {
  const groups = new Map<string, Set<string>>();
  const marks = new Map<string, ImportRecordMark>();
  for (const { id, name, time } of records) {
    marks.set(id, { time });
    const key = JSON.stringify([name, minuteOf(time)]);
    groups.set(key, (groups.get(key) ?? new Set()).add(id));
  }
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const ids = [...group].sort();
    const length = 1 + Math.max(...ids.slice(1).map((id, index) => sharedStart(ids[index]!, id)));
    for (const id of ids) marks.set(id, { ...marks.get(id)!, shortId: id.slice(0, length) });
  }
  return marks;
}

/**
 * The identity of each difference, in their order, judged over all of them so that a record is marked alike on every
 * page. The two copies of a link are of one pair that has a row here, so every end is a Session of this database, and
 * what is told of it is what is stored here. One statement for any number of differences.
 */
export function identifyDifferences(db: DatabaseSync, differences: readonly ImportDifference[]): DifferenceIdentity[] {
  const links = differences.filter(({ table }) => table === "session_links");
  const ids = links.flatMap(({ local }) => [String(local.session_id), String(local.related_session_id)]);
  const sessions = new Map(
    (ids.length > 0 ? rowsByIds(db, "sessions", "id", [...new Set(ids)]) : []).map((row) => [
      String(row.id),
      { id: String(row.id), name: String(row.title), time: String(row.completed_at) },
    ]),
  );
  const marks = marksOf([...sessions.values()]);
  const end = (id: string) => ({ id, title: sessions.get(id)!.name, ...marks.get(id)! });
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
    table === "session_links" ? { link: { local: copyOf(local), file: copyOf(file) } } : {},
  );
}
