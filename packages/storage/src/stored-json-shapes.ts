import {
  CHANGED_FILE_SOURCES,
  REPORT_SECTION_KEYS,
  type ProjectDataTable,
  type ReportSectionKey,
  type StoredJsonShape,
  type StoredNameRule,
} from "@work-intelligence/core";
import {
  redactJsonText,
  redactStoredText,
  redactStoredValue,
  redactValue,
  type CopiedBlocks,
  type RedactedText,
  type RedactedValue,
  type StoredShape,
} from "./secret-redaction.js";
import { cellOf } from "./stored-cells.js";

/** A changed-file entry without its path; without the names, a range in one entry could overwrite another's sources. */
const CHANGED_FILE_PROVENANCE: StoredJsonShape = {
  item: { props: { sources: { item: { names: { oneOf: CHANGED_FILE_SOURCES } } } } },
};
/** A time as zod's `z.iso.datetime({ offset: true })` writes one, and only such characters. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function nameTest(rule: StoredNameRule): (value: string) => boolean {
  if ("oneOf" in rule) {
    const values = new Set(rule.oneOf);
    return (value) => values.has(value);
  }
  if ("format" in rule) return (value) => ISO_TIME.test(value);
  return (value) => {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= rule.maxLength;
  };
}

const compiled = new WeakMap<StoredJsonShape, StoredShape>();
function compile(shape: StoredJsonShape): StoredShape {
  let result = compiled.get(shape);
  if (!result) {
    result = {
      ...(shape.props
        ? { props: new Map(Object.entries(shape.props).map(([key, child]) => [key, compile(child)])) }
        : {}),
      ...(shape.item ? { item: compile(shape.item) } : {}),
      // A name told by its length alone is free text; the other rules hold only a closed form.
      ...(shape.names ? { names: nameTest(shape.names), closed: !("maxLength" in shape.names) } : {}),
    };
    compiled.set(shape, result);
  }
  return result;
}

/** The shape masking reads for a stored JSON column: its cell's names; none for a column without names. */
export function storedShape(table: string, column: string): StoredShape | undefined {
  const cell = cellOf(table, column);
  if (!cell) throw new Error(`No stored shape is listed for ${table}.${column}.`);
  return cell.names ? compile(cell.names) : undefined;
}

/** The stored column of each report section. */
export const REPORT_BLOCK_COLUMNS: Readonly<Record<ReportSectionKey, string>> = {
  themes: "themes_json",
  highlights: "highlights_json",
  verification: "verification_json",
  comparison: "comparison_json",
  risks: "risks_json",
  decisions: "decisions_json",
  nextSteps: "next_steps_json",
};

/** The shape of each report section's stored column, by section, for masking a report's fields apart. */
export function reportBlockShapes(): Record<ReportSectionKey, StoredShape | undefined> {
  return Object.fromEntries(
    REPORT_SECTION_KEYS.map((key) => [key, storedShape("report_summaries", REPORT_BLOCK_COLUMNS[key])]),
  ) as Record<ReportSectionKey, StoredShape | undefined>;
}

function hasPath(entry: unknown): entry is { path: string } {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
  return typeof (entry as { path?: unknown }).path === "string";
}

/**
 * A path links an entry to its changed file, so it is kept as written. Everything else is masked as one document,
 * because one secret can span several references. An unchanged document is returned as given.
 */
function maskProvenance<T>(value: T, mask: <V>(document: V, shape: StoredShape) => RedactedValue<V>): RedactedValue<T> {
  const shape = compile(CHANGED_FILE_PROVENANCE);
  if (!Array.isArray(value)) return mask(value, shape);
  const rest = value.map((entry: unknown) => {
    if (!hasPath(entry)) return entry;
    const { path: _path, ...others } = entry;
    return others;
  });
  const masked = mask(rest, shape);
  if (JSON.stringify(masked.value) === JSON.stringify(rest)) return { value, redactions: masked.redactions };
  const restored = value.map((entry: unknown, index) =>
    hasPath(entry) ? { path: entry.path, ...(masked.value[index] as object) } : masked.value[index],
  );
  return { value: restored as T, redactions: masked.redactions };
}

/** The provenance a caller sends: new text. */
export function redactChangedFilesProvenance<T>(value: T): RedactedValue<T> {
  return maskProvenance(value, redactValue);
}

/** Provenance put together from what is stored or already masked: content rules only. */
export function redactStoredChangedFilesProvenance<T>(value: T): RedactedValue<T> {
  return maskProvenance(value, redactStoredValue);
}

/** `sessions.changed_files_provenance_json` read back later; `blocks` as for `redactJsonText`. */
export function redactChangedFilesProvenanceJson(text: string, blocks: boolean | CopiedBlocks = false): RedactedText {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return redactStoredText(text, undefined, blocks);
  }
  // A repeated key hides text from the parsed value, so text that does not serialize back is masked as written.
  if (JSON.stringify(value) !== text) return redactJsonText(text, compile(CHANGED_FILE_PROVENANCE), blocks);
  const masked = maskProvenance(value, <V>(document: V, shape: StoredShape) => {
    const result = redactJsonText(JSON.stringify(document), shape, blocks);
    return { value: JSON.parse(result.value) as V, redactions: result.redactions };
  });
  return { value: masked.value === value ? text : JSON.stringify(masked.value), redactions: masked.redactions };
}

/** Masks a value about to be stored in `table.column` as one document, with that column's shape. */
export function redactStored<T>(table: ProjectDataTable, column: string, value: T): RedactedValue<T> {
  return redactValue(value, storedShape(table, column));
}

/** A copy of what is already stored, kept in `table.column`: tags in it are text, only the content rules read it. */
export function redactStoredCopy<T>(table: ProjectDataTable, column: string, value: T): RedactedValue<T> {
  return redactStoredValue(value, storedShape(table, column));
}
