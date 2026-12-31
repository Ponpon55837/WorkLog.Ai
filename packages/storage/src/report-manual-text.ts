import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";

/** A state that cannot be read may hold some. */
const HOLDS_OVERRIDES = `CASE json_type(CASE WHEN json_valid(p.state_json) THEN p.state_json END, '$.overrides')
           WHEN 'array' THEN json_array_length(p.state_json, '$.overrides') > 0 ELSE 1 END`;

/**
 * Whether a version of the report that `summaryId` took the place of holds words the user wrote over the Agent's
 * (#747). They stay with that version, so the new one is shown without them. Read from the records of the publish, so
 * the same call sent again answers the same.
 */
export function replacesManualText(db: DatabaseSync, summaryId: string): boolean {
  const { found } = prepared(
    db,
    `SELECT EXISTS (
       SELECT 1 FROM report_summaries s
       CROSS JOIN ${throughIndex("idx_report_summary_replacements_group", "x")}
         ON x.project_id IS s.project_id AND x.period = s.period AND x.range_from = s.range_from
           AND x.range_to = s.range_to AND x.calendar_key IS s.calendar_key AND x.replaced_by_id = s.id
       CROSS JOIN ${throughIndex("sqlite_autoindex_report_presentations_2", "p")} ON p.summary_id = x.replaced_id
       WHERE s.id = ? AND ${HOLDS_OVERRIDES}
         AND p.revision = (SELECT MAX(newest.revision) FROM report_presentations newest
                           WHERE newest.summary_id = x.replaced_id)
     ) AS found`,
  ).get(summaryId) as { found: number };
  return found === 1;
}
