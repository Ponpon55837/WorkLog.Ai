// Every stored cell takes what a request or a writer may put in it, and takes and refuses what an import does.
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { decode } from "../../packages/core/src/index.js";
import {
  reportPresentationStateSchema,
  storedAgentReviewPagesSchema,
  storedAgentReviewResultsSchema,
  storedKnowledgeCandidateOverlapsSchema,
  storedKnowledgePageSectionsSchema,
  storedKnowledgeReviewSchema,
  storedKnowledgeSnapshotSchema,
  storedReportBlocksSchema,
  verificationSchema,
  workSummarySectionsSchema,
} from "../../packages/schema/src/index.js";
import { IMPORTED_JSON_SHAPES } from "../../packages/storage/src/project-data-json-shapes.js";
import { cellOf } from "../../packages/storage/src/stored-cells.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { boundaryValues } from "../helpers/json-shape-values.js";

const REPORT_COLUMNS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"];
/** The zod shape of the request, or of the writer, of each column that has one. */
const WRITTEN: Readonly<Record<string, z.ZodType>> = {
  "sessions.work_summary_json": workSummarySectionsSchema,
  "sessions.verification_json": verificationSchema,
  "session_verification_updates.resulting_json": verificationSchema,
  "knowledge.review_json": storedKnowledgeReviewSchema,
  "knowledge_audit.after_json": storedKnowledgeSnapshotSchema,
  "knowledge_candidates.overlaps_json": storedKnowledgeCandidateOverlapsSchema,
  "knowledge_pages.sections_json": storedKnowledgePageSectionsSchema,
  "knowledge_page_versions.sections_json": storedKnowledgePageSectionsSchema,
  "agent_review_requests.completion_pages_json": storedAgentReviewPagesSchema,
  "agent_review_submissions.results_json": storedAgentReviewResultsSchema,
  "report_presentations.state_json": reportPresentationStateSchema,
  ...Object.fromEntries(REPORT_COLUMNS.map((name) => [`report_summaries.${name}_json`, storedReportBlocksSchema])),
};

/**
 * An import still takes a JSON null in these, though it says nothing readers can read. They go once an import takes a cell
 * nobody can read, and the `.nullable()` of their shapes with them.
 */
const NULL_STILL_TAKEN = [
  "session_work_summary_updates.previous_work_summary_json",
  "session_work_summary_updates.resulting_work_summary_json",
  "session_work_summary_updates.work_summary_json",
  "sessions.changed_file_changes_json",
  "sessions.changed_files_json",
  "sessions.changed_files_provenance_json",
  "sessions.work_summary_json",
];

describe("a stored cell and the zod shapes", () => {
  it.each(Object.keys(WRITTEN))("takes everything the request or the writer of %s may hold", (field) => {
    const [table, column] = field.split(".") as [string, string];
    for (const text of boundaryValues(WRITTEN[field]!)) {
      // No writer gives a total below its own list, and an import refuses one; the zod shape cannot say so.
      if (/"total":0,"items":\[\{/.test(text)) continue;
      expect(decode(cellOf(table, column)!, text).kind, text).not.toBe("unreadable");
    }
  });

  it("takes what an import takes of every column, and nothing it refuses", () => {
    let compared = 0;
    const nullTaken = new Set<string>();
    for (const [table, columns] of Object.entries(IMPORTED_JSON_SHAPES))
      for (const [column, shape] of Object.entries(columns as Record<string, unknown>)) {
        if (typeof shape === "string") continue;
        const { schema } = shape as { schema: z.ZodType };
        const cell = cellOf(table, column)!;
        const texts = [...boundaryValues(schema), ...DAMAGED_TEXTS.filter((text): text is string => !!text)];
        for (const text of texts) {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            expect(decode(cell, text).kind, `${table}.${column} ${text}`).toBe("unreadable");
            continue;
          }
          if (value === null) {
            // One the cell takes is stored as SQL NULL before the import asks (`withoutJsonNulls`).
            if (!cell.accepts(null) && schema.safeParse(null).success) nullTaken.add(`${table}.${column}`);
            continue;
          }
          expect(cell.accepts(value), `${table}.${column} ${text}`).toBe(schema.safeParse(value).success);
          compared += 1;
        }
      }
    expect(compared).toBeGreaterThan(500);
    expect([...nullTaken].sort()).toEqual(NULL_STILL_TAKEN);
  });
});
