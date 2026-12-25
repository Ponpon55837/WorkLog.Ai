import type { DatabaseSync } from "node:sqlite";
import {
  PROJECT_DATA_IMPORT_STRATEGIES,
  PROJECT_DATA_TABLES,
  type ProjectDataCounts,
  type ProjectDataImportHistory,
  type ProjectDataImportHistoryItem,
} from "@work-intelligence/core";

interface ImportAuditRow {
  source_digest: string;
  imported_at: string;
  additions_json: string;
  skipped_json: string;
  conflicts_json: string;
  remapped_paths_json: string;
}

const HISTORY_LIMIT = 10;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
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
    if (typeof count === "number" && Number.isInteger(count) && count >= 0) counts[table] = count;
  }
  return counts;
}

function historyItem(row: ImportAuditRow, previous: ImportAuditRow | undefined): ProjectDataImportHistoryItem {
  const base = { importedAt: row.imported_at, sameSourceAsPrevious: previous?.source_digest === row.source_digest };
  const additions = countsOf(parseJson(row.additions_json));
  const skipped = countsOf(parseJson(row.skipped_json));
  const conflicts = countsOf(parseJson(row.conflicts_json));
  const details = parseJson(row.remapped_paths_json);
  if (!additions || !skipped || !conflicts || typeof details !== "object" || details === null) {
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
