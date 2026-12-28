import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { JSON_IDS } from "./project-data-export-rows.js";

/** The Sessions of a file, as an import of some of its projects sees them. */
export interface SelectedSessions {
  selected: ReadonlySet<string>;
  /** Whether the Session is of a project of the file that was not selected. */
  unselected: (id: string) => boolean;
}

/**
 * The file's links the import judges, and those of no Session of the file. A link is of both its Sessions, so it comes
 * with either:
 *
 *   taken(link) = (a selected or b selected) and each end is selected, or here already, or not known to the file
 *
 * An end the file does not know is left to the references, which refuse the link unless that Session is here. So the
 * projects of a file imported one after another, in any order, bring the links one import of them all brings.
 */
export function linksOfSelection(
  db: DatabaseSync,
  links: readonly ProjectDataRow[],
  { selected, unselected }: SelectedSessions,
): { taken: ProjectDataRow[]; missing: ProjectDataRow[] } {
  const endsOf = (row: ProjectDataRow) => [String(row.session_id), String(row.related_session_id)];
  const others = new Set(links.flatMap(endsOf).filter((id) => unselected(id)));
  const here = new Set(
    others.size === 0
      ? []
      : (
          db.prepare(`SELECT id FROM sessions WHERE id IN ${JSON_IDS}`).all(JSON.stringify([...others])) as Array<{
            id: string;
          }>
        ).map(({ id }) => id),
  );
  const taken: ProjectDataRow[] = [];
  const missing: ProjectDataRow[] = [];
  for (const row of links) {
    const ends = endsOf(row);
    if (ends.some((id) => selected.has(id))) {
      if (ends.every((id) => !others.has(id) || here.has(id))) taken.push(row);
    } else if (!ends.every(unselected)) {
      missing.push(row);
    }
  }
  return { taken, missing };
}
