/** Which sources of a Knowledge page's sections need a check, and why. */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageReviewReason, KnowledgePageReviewSection } from "@work-intelligence/core";
import type { SessionFileColumns } from "./knowledge-page-progress.js";
import { citedSessionIds, type PageRow, type StoredKnowledgePageSection } from "./knowledge-page-row.js";
import { baselineOf, parseMarks, sourceNeedsCheck, voidReasons } from "./knowledge-page-source-marks.js";
import { prepared } from "./prepared-statements.js";
import { byIdList, ID_PROJECT_MATCH, idListJson, idProjectListJson } from "./query/single-candidate.js";

interface CitedSessionRow {
  id: string;
  project_id: string;
  title: string;
  voided_at: string | null;
  /** `content_seq`: the write that last changed what the Session says. */
  changed_revision: number;
}
/** What a page's basis reads of a cited Session besides. */
type CitedFileColumns = Omit<SessionFileColumns, "id">;
export const CITED_FILE_COLUMNS = ["changed_files_json", "changed_files_confirmed"] as const satisfies ReadonlyArray<
  keyof CitedFileColumns
>;
export type CitedFileSources = CitedSources<CitedSessionRow & CitedFileColumns>;

type CitedSessionVoidEventRow = {
  target_id: string;
  action: "voided" | "restored";
  occurred_at: string;
};

export interface CitedSources<Row extends CitedSessionRow = CitedSessionRow> {
  readonly sessions: ReadonlyMap<string, Row>;
  readonly voidEvents: ReadonlyMap<string, readonly CitedSessionVoidEventRow[]>;
}

/** The Sessions the pages cite, with `columns` of each, and what was voided or restored of them, each kind in one read. */
export function readCitedSources<Column extends keyof CitedFileColumns = never>(
  db: DatabaseSync,
  rows: ReadonlyArray<Pick<PageRow, "id" | "project_id">>,
  sectionsByPage: ReadonlyMap<string, readonly StoredKnowledgePageSection[]>,
  columns: readonly Column[] = [],
): CitedSources<CitedSessionRow & Pick<CitedFileColumns, Column>> {
  const sessions = new Map<string, CitedSessionRow & Pick<CitedFileColumns, Column>>();
  const voidEvents = new Map<string, CitedSessionVoidEventRow[]>();
  const citedIds = [...new Set([...sectionsByPage.values()].flatMap(citedSessionIds))];
  if (citedIds.length === 0) return { sessions, voidEvents };
  // A cited Session counts only in its page's project (any other reads as missing), so it is read by that key.
  const citedKeys = idProjectListJson(
    rows.flatMap((row) => citedSessionIds(sectionsByPage.get(row.id) ?? []).map((id) => [id, row.project_id] as const)),
  );
  for (const source of prepared(
    db,
    `SELECT s.id, s.project_id, s.title, s.voided_at, ${columns.map((column) => `s.${column}, `).join("")}s.content_seq AS changed_revision
       FROM ${byIdList("idx_sessions_id_project", "s")} ON ${ID_PROJECT_MATCH("s")}`,
  ).all(citedKeys) as unknown as Array<CitedSessionRow & Pick<CitedFileColumns, Column>>) {
    sessions.set(source.id, source);
  }
  for (const event of prepared(
    db,
    `SELECT a.target_id, a.action, a.occurred_at
       FROM ${byIdList("idx_void_audit_target", "a")} ON a.target_id = ids.value AND a.target_type = 'session'
       ORDER BY a.occurred_at ASC, a.rowid ASC`,
  ).all(idListJson(citedIds)) as CitedSessionVoidEventRow[]) {
    const events = voidEvents.get(event.target_id) ?? [];
    events.push(event);
    voidEvents.set(event.target_id, events);
  }
  return { sessions, voidEvents };
}

/** The sections of a page with a source to check, each with its sources and what happened to them. */
export function reviewSectionsOf(
  row: Pick<PageRow, "project_id" | "sourced_through" | "source_marks_json">,
  sections: readonly StoredKnowledgePageSection[],
  cited: CitedSources,
): KnowledgePageReviewSection[] {
  const reviewSections: KnowledgePageReviewSection[] = [];
  const marks = parseMarks(row.source_marks_json);
  for (const [index, section] of sections.entries()) {
    const baseline = baselineOf(section, row.sourced_through);
    const sources = [...new Set(section.sourceSessionIds)].flatMap((sourceSessionId) => {
      const source = cited.sessions.get(sourceSessionId);
      let reasons = new Set<KnowledgePageReviewReason>();
      if (!source || source.project_id !== row.project_id) {
        reasons.add("source_missing");
      } else {
        const events = cited.voidEvents.get(sourceSessionId) ?? [];
        if (!baseline) {
          reasons.add("source_state_unknown");
          voidReasons(reasons, source.voided_at, baseline, events);
        } else if (sourceNeedsCheck(marks[index], sourceSessionId, source.changed_revision)) {
          // Whether it needs a check is the marks' alone; the baseline only says what happened to it since.
          reasons.add("source_updated_after_save");
          voidReasons(reasons, source.voided_at, baseline, events);
        }
      }
      return reasons.size > 0
        ? [
            {
              sourceSessionId,
              title: source?.project_id === row.project_id ? source.title : "來源無法存取",
              reasons: [...reasons],
            },
          ]
        : [];
    });
    if (sources.length > 0) reviewSections.push({ heading: section.heading, sources });
  }
  return reviewSections;
}
