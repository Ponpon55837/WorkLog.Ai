/**
 * The marks the upgrade gives the pages written before 1.8 (#659): `k` is the data revision now and `P` the sources named
 * by the rules below, which compare times; only the upgrade asks them. Every source 1.7.36 named, in a list or an Agent
 * read, is in `P`. One more kind is: a cited source received here after the page's last review whose completion the page's
 * position had already passed, which 1.7.36 named only where it could match the source to a section.
 *
 *   s ∈ P(σ) ⟺ s is here ∧ released(σ, s) ≠ ∅
 *   released = no baseline ∨ updated(s) > C ∨ (changed(s) > w ∧ s ≤ position) ∨ voided or restored after C
 */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageReviewReason } from "@work-intelligence/core";
import { CHANGED_REVISION_SQL, knownRevision, parseBasis } from "./knowledge-page-progress.js";
import { baselineOf, type SectionMark, type SourceVoidEvent, voidReasons } from "./knowledge-page-source-marks.js";
import { compareSqlText } from "./sql-text-order.js";
import { citingSections } from "./knowledge-page-row.js";

interface ReleasedSource {
  id: string;
  completed_at: string;
  content_updated_at: string;
  voided_at: string | null;
  changed_revision: number;
}

interface LandedPage {
  id: string;
  project_id: string;
  sections_json: string;
  sourced_through: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
}

/**
 * Whether the page's position has passed the source. Only such a one reached a read of 1.7.36 as changed by its
 * revision: a later one was listed as new, not as a change to what the page cites. A position without a Session id is
 * reached by its time alone.
 */
function passed(page: LandedPage, source: ReleasedSource): boolean {
  if (page.covered_through_completed_at === null) return false;
  const time = compareSqlText(source.completed_at, page.covered_through_completed_at);
  if (time !== 0) return time < 0;
  return page.covered_through_session_id === null || compareSqlText(source.id, page.covered_through_session_id) <= 0;
}

function releasedSourceReasons(
  page: LandedPage,
  source: ReleasedSource,
  baseline: string | null,
  events: readonly SourceVoidEvent[],
  known: number,
): Set<KnowledgePageReviewReason> {
  const reasons = new Set<KnowledgePageReviewReason>();
  if (!baseline) reasons.add("source_state_unknown");
  else if (source.content_updated_at > baseline || (source.changed_revision > known && passed(page, source))) {
    reasons.add("source_updated_after_save");
  }
  voidReasons(reasons, source.voided_at, baseline, events, false);
  return reasons;
}

/**
 * Writes `source_marks_json` only; the caller holds the triggers off, so nothing else moves. One statement per page and
 * its cited Sessions.
 */
export function landSourceMarks(db: DatabaseSync): void {
  // Without a page there is nothing to land, and nothing else is read.
  if (!db.prepare("SELECT 1 FROM knowledge_pages LIMIT 1").get()) return;
  // `currentDataRevision`, without the schema package its module imports.
  const { revision: k } = db
    .prepare("SELECT data_revision AS revision FROM change_revisions WHERE singleton = 1")
    .get() as {
    revision: number;
  };
  const pages = db
    .prepare(
      `SELECT id, project_id, sections_json, sourced_through, reviewed_through_revision, review_basis_json,
         covered_through_completed_at, covered_through_session_id
       FROM knowledge_pages`,
    )
    .all() as unknown as LandedPage[];
  // A Session of another project, or none here, is named as missing without a mark.
  const sourcesOf = db.prepare(
    `SELECT id, completed_at, COALESCE(content_updated_at, updated_at) AS content_updated_at, voided_at,
       ${CHANGED_REVISION_SQL("sessions")} AS changed_revision
     FROM sessions WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`,
  );
  // Read once for all pages: no index holds the target yet, so a read per page would pass every row for each.
  const events = new Map<string, SourceVoidEvent[]>();
  for (const event of db
    .prepare(
      `SELECT target_id, action, occurred_at FROM void_audit WHERE target_type = 'session'
       ORDER BY occurred_at ASC, rowid ASC`,
    )
    .iterate() as unknown as Iterable<SourceVoidEvent & { target_id: string }>) {
    const held = events.get(event.target_id);
    if (held) held.push(event);
    else events.set(event.target_id, [event]);
  }
  const write = db.prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE id = ?");
  for (const page of pages) {
    const sections = citingSections(page);
    // Left without marks: once somebody can read its sections, each source of theirs is to be checked.
    if (sections === "unreadable") continue;
    const cited = JSON.stringify([...new Set(sections.flatMap((section) => section.sourceSessionIds))]);
    const sources = new Map(
      (sourcesOf.all(page.project_id, cited) as unknown as ReleasedSource[]).map((source) => [source.id, source]),
    );
    const known = knownRevision(page.reviewed_through_revision, parseBasis(page.review_basis_json));
    const marks = sections.map((section): SectionMark => {
      const baseline = baselineOf(section, page.sourced_through);
      return {
        k,
        stale: [...new Set(section.sourceSessionIds)].filter((id) => {
          const source = sources.get(id);
          return !!source && releasedSourceReasons(page, source, baseline, events.get(id) ?? [], known).size > 0;
        }),
      };
    });
    write.run(JSON.stringify(marks), page.id);
  }
}
