/**
 * How many Sessions wait for a Knowledge page. The kept state says it when it is that of the records in the reading
 * transaction; otherwise the same derivation is made from the records, so the numbers are always the exact ones.
 */
import type { DatabaseSync } from "node:sqlite";
import type { PageRow } from "./knowledge-page-row.js";
import { prepared } from "./prepared-statements.js";
import { countReadable, KNOWLEDGE_PAGE_STATE, type StateRow } from "./projector/knowledge-page-state.js";
import { projectionReadState } from "./projector/read-gate.js";
import { idListJson } from "./query/single-candidate.js";

export interface PageCounts {
  /** At or before the position and waiting again: they arrived late or came back. */
  late: number;
  /** Arrivals at or before the position that no file and no link ties to a source. */
  apart: number;
  /** After the position; 0 for a page without one. */
  after: number;
  /** Whether a section has a source to check. */
  stale: boolean;
}

/** A page's row of the state, with R of its project. */
type PageState = Pick<StateRow, "page_id" | "seen" | "late" | "apart" | "stale"> & { readable: number };

type PageKey = Pick<PageRow, "id" | "project_id">;

const projectsOf = (rows: readonly PageKey[]): string[] => [...new Set(rows.map((row) => row.project_id))];

/** `after = R − seen − late`. */
const countsOf = (pages: readonly PageState[]): Map<string, PageCounts> =>
  new Map(
    pages.map(({ page_id, readable, seen, late, apart, stale }) => [
      page_id,
      { late, apart, after: seen === null ? 0 : readable - seen - late, stale: stale === 1 },
    ]),
  );

/**
 * Whether the kept state of these projects is that of the records now. Call it in the transaction that reads the rows; a
 * caller that needs the answer for more than one of these reads passes it on as `kept`.
 */
export function isKept(db: DatabaseSync, projectIds: readonly string[]): boolean {
  return projectionReadState(db, [{ projection: KNOWLEDGE_PAGE_STATE }], projectIds).completeness.state === "complete";
}

/** The counts of `rows` by page, or nothing while the kept state is not that of the records. Two seeks a page. */
export function keptCounts(
  db: DatabaseSync,
  rows: readonly PageKey[],
  kept = isKept(db, projectsOf(rows)),
): Map<string, PageCounts> | undefined {
  if (!kept) return undefined;
  const states = prepared(
    db,
    `SELECT st.page_id, st.seen, st.late, st.apart, st.stale, r.readable
       FROM knowledge_page_state st LEFT JOIN knowledge_page_projects r ON r.project = st.project
       WHERE st.page_id IN (SELECT value FROM json_each(?))`,
  ).all(idListJson(rows.map((row) => row.id)));
  return countsOf(states as unknown as PageState[]);
}

/**
 * The counts of `rows` by page. While the kept state is behind, the pages of a project share one scan of its Sessions
 * when a read transaction is open (`ReadableSessions`): O(pages + Sessions of their projects + files to judge).
 */
export function pageCounts(
  db: DatabaseSync,
  rows: readonly PageKey[],
  kept = isKept(db, projectsOf(rows)),
): Map<string, PageCounts> {
  const counts = keptCounts(db, rows, kept);
  if (counts) return counts;
  const readable = new Map(projectsOf(rows).map((id) => [id, countReadable(db, id)]));
  return countsOf(
    rows.flatMap(({ id, project_id }) =>
      (
        KNOWLEDGE_PAGE_STATE.derive(db, { type: "knowledge_page", id }).rows
          .knowledge_page_state as unknown as StateRow[]
      ).map((state) => ({ ...state, readable: readable.get(project_id)! })),
    ),
  );
}

/** R of a project: its readable Sessions. */
export function readableSessions(db: DatabaseSync, projectId: string, kept = isKept(db, [projectId])): number {
  if (!kept) return countReadable(db, projectId);
  const state = db.prepare("SELECT readable FROM knowledge_page_projects WHERE project_id = ?").get(projectId);
  return (state as { readable: number } | undefined)?.readable ?? 0;
}
