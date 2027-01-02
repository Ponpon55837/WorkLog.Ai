import { decode, type Cell, type CellValue, type Unreadable } from "@work-intelligence/core";
import { CELLS, WHOLE_CHANGED_FILES } from "./stored-cells.js";

/** The fields of a record that come from one JSON column each. `CELLS` says what each column holds. */
const FIELDS = {
  sessions: {
    workSummary: "work_summary_json",
    changedFiles: "changed_files_json",
    changedFilesProvenance: "changed_files_provenance_json",
    changedFileChanges: "changed_file_changes_json",
    verification: "verification_json",
  },
  work_events: { details: "details_json" },
  session_verification_updates: { previous: "previous_json", resulting: "resulting_json" },
  knowledge: {
    tags: "tags_json",
    references: "references_json",
    appliesTo: "applies_to_json",
    review: "review_json",
    conventionWithdrawal: "convention_withdrawal_json",
  },
  knowledge_audit: { before: "before_json", after: "after_json", changedFields: "changed_fields_json" },
  knowledge_candidates: {
    tags: "tags_json",
    references: "references_json",
    appliesTo: "applies_to_json",
    overlaps: "overlaps_json",
  },
  knowledge_candidate_requests: { sourceSessionIds: "source_session_ids_json" },
  metadata_backfill_requests: { sourceSessionIds: "source_session_ids_json" },
  report_synthesis_requests: { sourceSessionIds: "source_session_ids_json", calendar: "calendar_json" },
  report_summaries: {
    themes: "themes_json",
    highlights: "highlights_json",
    verification: "verification_json",
    comparison: "comparison_json",
    risks: "risks_json",
    decisions: "decisions_json",
    nextSteps: "next_steps_json",
    sourceSessionIds: "source_session_ids_json",
  },
  agent_read_audit: { sessionIds: "session_ids_json", knowledgeIds: "knowledge_ids_json" },
} as const satisfies { [T in keyof typeof CELLS]?: Readonly<Record<string, keyof (typeof CELLS)[T]>> };

/** By column: the cell that judges a list whose readable entries are given beside its mark. */
const WHOLE: Readonly<Record<string, Cell<unknown>>> = { changed_files_json: WHOLE_CHANGED_FILES };

type Table = keyof typeof FIELDS;
export type FieldOf<T extends Table> = keyof (typeof FIELDS)[T] & string;
type ColumnOf<T extends Table, F extends FieldOf<T>> = (typeof FIELDS)[T][F] & keyof (typeof CELLS)[T];
type Values<T extends Table, F extends FieldOf<T>> = { [K in F]?: CellValue<(typeof CELLS)[T][ColumnOf<T, K>]> };
type Row<T extends Table, F extends FieldOf<T>> = { readonly [C in ColumnOf<T, F> & string]?: string | null };

/**
 * The stored values of `fields`, and the names of those nobody can read whole, which a record carries beside them. A field
 * that is in neither has nothing stored.
 */
export function readFields<T extends Table, F extends FieldOf<T>>(
  table: T,
  row: Row<T, F>,
  fields: readonly F[],
): { values: Values<T, F>; marks: Unreadable<F> } {
  const values: Partial<Record<F, unknown>> = {};
  const unreadable: F[] = [];
  const cells = CELLS[table] as Readonly<Record<string, Cell<unknown>>>;
  for (const field of fields) {
    const column = FIELDS[table][field] as string;
    const text = (row as Readonly<Record<string, string | null | undefined>>)[column];
    const read = decode(cells[column]!, text);
    if (read.kind === "value") values[field] = read.value;
    const whole = WHOLE[column] ? decode(WHOLE[column], text) : read;
    if (whole.kind === "unreadable") unreadable.push(field);
  }
  return { values: values as Values<T, F>, marks: unreadable.length > 0 ? { unreadable } : {} };
}

/** The stored texts of `fields` nobody can read. */
export function unreadableTexts<T extends Table, F extends FieldOf<T>>(
  table: T,
  row: Row<T, F>,
  fields: readonly F[],
): ReadonlyMap<F, string> {
  const columns = FIELDS[table] as Readonly<Record<F, string>>;
  const texts = row as Readonly<Record<string, string | null | undefined>>;
  return new Map(
    (readFields(table, row, fields).marks.unreadable ?? []).map((field) => [field, texts[columns[field]]!] as const),
  );
}

/** The columns of `fields`, for a read of them. */
export const columnsOf = <T extends Table>(table: T, fields: readonly FieldOf<T>[]): string =>
  fields.map((field) => FIELDS[table][field] as string).join(", ");

/** The marks of a record that a smaller one built from it keeps: those of the parts it is built from. */
export function marksOf<F extends string>(
  record: { unreadable?: readonly string[] },
  parts: readonly F[],
): Unreadable<F> {
  const unreadable = parts.filter((part) => record.unreadable?.includes(part));
  return unreadable.length > 0 ? { unreadable } : {};
}

/** The marks of a record whose fields were read in several goes. */
export function joinMarks<F extends string>(...marks: ReadonlyArray<Unreadable<F>>): Unreadable<F> {
  const unreadable = marks.flatMap((mark) => mark.unreadable ?? []);
  return unreadable.length > 0 ? { unreadable: [...new Set(unreadable)] } : {};
}
