import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  PROJECT_DATA_IMPORT_STRATEGIES,
  PROJECT_DATA_TABLES,
  type ImportTakenCounts,
  type ProjectDataCounts,
  type ProjectDataImportHistory,
  type ProjectDataImportHistoryItem,
} from "@work-intelligence/core";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

interface ImportAuditRow {
  source_digest: string;
  imported_at: string;
  additions_json: string;
  skipped_json: string;
  conflicts_json: string;
  remapped_paths_json: string;
}

const HISTORY_LIMIT = 10;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only known tables with whole counts leave the audit row; `null` when there is no count object at all. */
function countsOf(value: unknown): ProjectDataCounts | null {
  if (!isRecord(value)) return null;
  const counts: ProjectDataCounts = {};
  for (const table of PROJECT_DATA_TABLES) {
    const count = value[table];
    if (isCount(count)) counts[table] = count;
  }
  return counts;
}

/** `countsOf`, or `null` when one of its counts is damaged: the total of the others would be too small. */
function wholeCountsOf(value: unknown): ProjectDataCounts | null {
  return isRecord(value) && Object.values(value).every(isCount) ? countsOf(value) : null;
}

function takenOf(value: unknown): ImportTakenCounts | null {
  if (!isRecord(value)) return null;
  const { file, local, undecided } = value;
  return isCount(file) && isCount(local) && isCount(undecided) ? { file, local, undecided } : null;
}

function historyItem(row: ImportAuditRow, previous: ImportAuditRow | undefined): ProjectDataImportHistoryItem {
  const base = { importedAt: row.imported_at, sameSourceAsPrevious: previous?.source_digest === row.source_digest };
  const cells = CELLS.project_data_import_audits;
  const additions = countsOf(withoutWord(decode(cells.additions_json, row.additions_json), "beside"));
  const skipped = countsOf(withoutWord(decode(cells.skipped_json, row.skipped_json), "beside"));
  const conflicts = countsOf(withoutWord(decode(cells.conflicts_json, row.conflicts_json), "beside"));
  const details = withoutWord(decode(cells.remapped_paths_json, row.remapped_paths_json), "beside");
  if (!additions || !skipped || !conflicts || !details) {
    return { ...base, unreadable: true };
  }
  // The first format was an array of path counts, which recorded none of the fields below.
  const recorded = isRecord(details) ? details : {};
  return {
    ...base,
    additions,
    skipped,
    conflicts,
    strategy: PROJECT_DATA_IMPORT_STRATEGIES.find((strategy) => strategy === recorded.strategy) ?? null,
    updates: countsOf(recorded.updates),
    keptLocal: countsOf(recorded.keptLocal),
    renumbered: countsOf(recorded.renumbered),
    replacedLocal: countsOf(recorded.replacedLocal),
    changed: typeof recorded.changed === "boolean" ? recorded.changed : null,
    taken: takenOf(recorded.taken),
    deletedHere: wholeCountsOf(recorded.deletedHere),
    deletedAlone: wholeCountsOf(recorded.deletedAlone),
  };
}

export function readImportHistory(db: DatabaseSync): ProjectDataImportHistory {
  // One row past the limit answers `hasOlder` and compares the oldest listed file with the one before it.
  const rows = db
    .prepare(
      `SELECT source_digest, imported_at, additions_json, skipped_json, conflicts_json, remapped_paths_json
       FROM project_data_import_audits
       ORDER BY imported_at DESC, id DESC
       LIMIT ?`,
    )
    .all(HISTORY_LIMIT + 1) as unknown as ImportAuditRow[];
  return {
    items: rows.slice(0, HISTORY_LIMIT).map((row, index) => historyItem(row, rows[index + 1])),
    hasOlder: rows.length > HISTORY_LIMIT,
  };
}
