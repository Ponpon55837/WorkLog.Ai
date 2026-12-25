/**
 * Whether a source a Knowledge page's section cites needs to be checked (#659). Each section carries, on this database
 * only, `k` (the data revision its content knows its sources up to) and `P` (the sources that already needed a check
 * when the section landed here without a read of this database):
 *
 *   needsCheck(σ, s) ⟺ s ∈ P(σ) ∨ content_seq(s) > k(σ)
 *
 * No time is compared, so a clock of another computer, a link and a sources-only edit decide nothing. The releases
 * before 1.8 compared times; their rule is kept here for what lands a section (`P` at the upgrade) and for the frozen
 * reminder revision.
 */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageReviewReason } from "@work-intelligence/core";
import { CHANGED_REVISION_SQL, knownRevision, parseBasis } from "./knowledge-page-progress.js";
import { parseJson } from "./stored-json.js";

/** One per stored section, in the same order; `knowledge_pages.source_marks_json`. */
export interface SectionMark {
  k: number;
  stale: string[];
}

export interface SourceVoidEvent {
  action: "voided" | "restored";
  occurred_at: string;
}

interface ReleasedSource {
  content_updated_at: string;
  voided_at: string | null;
  changed_revision: number;
}

export function parseMarks(json: string | null | undefined): SectionMark[] {
  return parseJson<SectionMark[]>(json ?? "[]", []);
}

/** A section without a mark knows nothing of its sources. */
export function sourceNeedsCheck(mark: SectionMark | undefined, sourceId: string, contentSeq: number): boolean {
  return mark === undefined || mark.stale.includes(sourceId) || contentSeq > mark.k;
}

/** The void and restore reasons: what happened to the source at or after the section's baseline, or ever if unknown. */
export function voidReasons(
  reasons: Set<KnowledgePageReviewReason>,
  voidedAt: string | null,
  baseline: string | null,
  events: readonly SourceVoidEvent[],
): void {
  for (const event of events) {
    if (!baseline || event.occurred_at >= baseline) {
      reasons.add(event.action === "voided" ? "source_voided_after_save" : "source_restored_after_save");
    }
  }
  if (voidedAt && (!baseline || voidedAt >= baseline)) reasons.add("source_voided_after_save");
}

/**
 * The reasons the releases before 1.8 gave a source of this page's project. `known` is what an Agent's read also
 * compared (`changed_revision > known`); their lists did not.
 */
export function releasedSourceReasons(
  source: ReleasedSource,
  baseline: string | null,
  events: readonly SourceVoidEvent[],
  known: number | undefined,
): Set<KnowledgePageReviewReason> {
  const reasons = new Set<KnowledgePageReviewReason>();
  if (!baseline) reasons.add("source_state_unknown");
  else if (source.content_updated_at >= baseline || (known !== undefined && source.changed_revision > known)) {
    reasons.add("source_updated_after_save");
  }
  voidReasons(reasons, source.voided_at, baseline, events);
  return reasons;
}

/** A section's baseline: its own stored one, else the page's `sourced_through`. */
export function baselineOf(section: { sourcedThrough?: string | null }, pageSourcedThrough: string | null) {
  return "sourcedThrough" in section ? (section.sourcedThrough ?? null) : pageSourcedThrough;
}

/** Takes a permanently deleted Session out of every `P`. One pass over the pages that name it. */
export function dropMarkedSource(db: DatabaseSync, sessionId: string): void {
  const pages = db
    .prepare("SELECT id, source_marks_json FROM knowledge_pages WHERE instr(source_marks_json, ?) > 0")
    .all(JSON.stringify(sessionId)) as Array<{ id: string; source_marks_json: string }>;
  const write = db.prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE id = ?");
  for (const page of pages) {
    const marks = parseMarks(page.source_marks_json);
    write.run(
      JSON.stringify(marks.map((mark) => ({ k: mark.k, stale: mark.stale.filter((id) => id !== sessionId) }))),
      page.id,
    );
  }
}

/**
 * The upgrade's marks: `k` is the data revision now and `P` the sources the released rules (a list's or an Agent
 * read's) name now, so every verdict is the same before and after. Writes `source_marks_json` only; the caller holds
 * the triggers off, so nothing else moves. One statement per page and its cited Sessions.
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
      `SELECT id, project_id, sections_json, sourced_through, reviewed_through_revision, review_basis_json
       FROM knowledge_pages`,
    )
    .all() as Array<{
    id: string;
    project_id: string;
    sections_json: string;
    sourced_through: string | null;
    reviewed_through_revision: number;
    review_basis_json: string | null;
  }>;
  const sourcesOf = db.prepare(
    `SELECT id, COALESCE(content_updated_at, updated_at) AS content_updated_at, voided_at,
       ${CHANGED_REVISION_SQL("sessions")} AS changed_revision
     FROM sessions WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`,
  );
  const eventsOf = db.prepare(
    `SELECT target_id, action, occurred_at FROM void_audit
     WHERE target_type = 'session' AND target_id IN (SELECT value FROM json_each(?))
     ORDER BY occurred_at ASC, rowid ASC`,
  );
  const write = db.prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE id = ?");
  for (const page of pages) {
    const sections = parseJson<Array<{ sourceSessionIds: string[]; sourcedThrough?: string | null }>>(
      page.sections_json,
      [],
    );
    const cited = JSON.stringify([...new Set(sections.flatMap((section) => section.sourceSessionIds))]);
    const sources = new Map(
      (sourcesOf.all(page.project_id, cited) as unknown as Array<ReleasedSource & { id: string }>).map((source) => [
        source.id,
        source,
      ]),
    );
    const events = new Map<string, SourceVoidEvent[]>();
    for (const event of eventsOf.all(cited) as unknown as Array<SourceVoidEvent & { target_id: string }>) {
      events.set(event.target_id, [...(events.get(event.target_id) ?? []), event]);
    }
    const known = knownRevision(page.reviewed_through_revision, parseBasis(page.review_basis_json));
    const marks = sections.map((section): SectionMark => {
      const baseline = baselineOf(section, page.sourced_through);
      return {
        k,
        stale: [...new Set(section.sourceSessionIds)].filter((id) => {
          const source = sources.get(id);
          return !source || releasedSourceReasons(source, baseline, events.get(id) ?? [], known).size > 0;
        }),
      };
    });
    write.run(JSON.stringify(marks), page.id);
  }
}
