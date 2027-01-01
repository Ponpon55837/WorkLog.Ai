/**
 * Whether a source a Knowledge page's section cites needs to be checked (#659). Each section carries, on this database
 * only, `k` (the data revision its content knows its sources up to) and `P` (the sources that already needed a check
 * when the section landed here without a read of this database):
 *
 *   needsCheck(σ, s) ⟺ s ∈ P(σ) ∨ content_seq(s) > k(σ)
 *
 * No time is compared, so a clock of another computer, a link and a sources-only edit decide nothing. The releases
 * before 1.8 compared times; their rule lands a section at the upgrade (`knowledge-page-source-landing.ts`).
 */
import type { DatabaseSync } from "node:sqlite";
import { decode, type KnowledgePageReviewReason } from "@work-intelligence/core";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

/** One per stored section, in the same order; `knowledge_pages.source_marks_json`. */
export interface SectionMark {
  k: number;
  stale: string[];
}

export interface SourceVoidEvent {
  action: "voided" | "restored";
  occurred_at: string;
}

export function parseMarks(json: string | null | undefined): SectionMark[] {
  return withoutWord(decode(CELLS.knowledge_pages.source_marks_json, json), "again") ?? [];
}

/** What a section whose page has no mark for it knows of its sources: nothing, so each is to be checked. */
export const unknownMark = (sources: readonly string[]): SectionMark => ({ k: 0, stale: [...new Set(sources)] });

/** A section without a mark knows nothing of its sources. */
export function sourceNeedsCheck(mark: SectionMark | undefined, sourceId: string, contentSeq: number): boolean {
  return mark === undefined || mark.stale.includes(sourceId) || contentSeq > mark.k;
}

/**
 * The void and restore reasons: what happened to the source at or after the section's baseline, or ever if unknown.
 * `atBaseline` false leaves the baseline's own instant out, as the releases before 1.8 did.
 */
export function voidReasons(
  reasons: Set<KnowledgePageReviewReason>,
  voidedAt: string | null,
  baseline: string | null,
  events: readonly SourceVoidEvent[],
  atBaseline = true,
): void {
  const since = (at: string) => !baseline || at > baseline || (atBaseline && at === baseline);
  for (const event of events) {
    if (since(event.occurred_at)) {
      reasons.add(event.action === "voided" ? "source_voided_after_save" : "source_restored_after_save");
    }
  }
  if (voidedAt && since(voidedAt)) reasons.add("source_voided_after_save");
}

/** A section's baseline: its own stored one, else the page's `sourced_through`. */
export function baselineOf(section: { sourcedThrough?: string | null }, pageSourcedThrough: string | null) {
  return "sourcedThrough" in section ? (section.sourcedThrough ?? null) : pageSourcedThrough;
}

/**
 * Takes a permanently deleted Session out of every `P`. One pass over the pages that name it. Marks that nobody can read
 * cannot lose one name, nor stay with it: the page is left without any, and each of its sources is to be checked again.
 */
export function dropMarkedSource(db: DatabaseSync, sessionId: string): void {
  const pages = db
    .prepare("SELECT id, source_marks_json FROM knowledge_pages WHERE instr(source_marks_json, ?) > 0")
    .all(sessionId) as Array<{ id: string; source_marks_json: string }>;
  const write = db.prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE id = ?");
  for (const page of pages) {
    const marks = decode(CELLS.knowledge_pages.source_marks_json, page.source_marks_json);
    const left =
      marks.kind === "value"
        ? JSON.stringify(marks.value.map(({ k, stale }) => ({ k, stale: stale.filter((id) => id !== sessionId) })))
        : null;
    write.run(left, page.id);
  }
}
