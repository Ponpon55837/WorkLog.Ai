import type { DatabaseSync } from "node:sqlite";
import type { ImportDifferenceRow, ImportLinkCopy, ImportLinkEnd, ProjectDataRow } from "@work-intelligence/core";
import { rowsByIds } from "./project-data-export.js";
import { linkRowOf } from "./session-link-merge.js";

type LinkCopies = NonNullable<ImportDifferenceRow["link"]>;

/**
 * Both copies of each link with the Sessions they go between. The two copies are of one pair that has a row here, so
 * every end is a Session of this database. One statement for any number of links.
 */
export function readLinkCopies(
  db: DatabaseSync,
  links: ReadonlyArray<{ id: string; copies: Readonly<Record<keyof LinkCopies, ProjectDataRow>> }>,
): Map<string, LinkCopies> {
  if (links.length === 0) return new Map();
  const ids = links.flatMap(({ copies }) => [String(copies.local.session_id), String(copies.local.related_session_id)]);
  const ends = new Map<string, ImportLinkEnd>(
    rowsByIds(db, "sessions", "id", [...new Set(ids)]).map((row) => {
      const id = String(row.id);
      return [id, { id, title: String(row.title), completedAt: String(row.completed_at) }];
    }),
  );
  const copyOf = (row: ProjectDataRow): ImportLinkCopy => {
    const link = linkRowOf(row);
    return {
      from: ends.get(link.session_id)!,
      to: ends.get(link.related_session_id)!,
      relation: link.relation,
      removed: link.removed_at !== null,
    };
  };
  return new Map(links.map(({ id, copies }) => [id, { local: copyOf(copies.local), file: copyOf(copies.file) }]));
}
