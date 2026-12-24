// What a version stands for: the content columns of the five tables, as the brief settles them. One definition, read by
// the triggers (SQL), by the truth (JavaScript) and by the recorder.
import { projectDataExportTableColumns } from "../../../packages/schema/dist/index.js";
import { LOCAL_DERIVED_FIELDS } from "../../../packages/storage/dist/project-data-transfer.js";

export const TABLES = ["sessions", "knowledge", "session_decisions", "outstanding_items", "knowledge_pages"];
const WRITE_TIMES = ["created_at", "updated_at", "content_updated_at"];
/** Places and words the row of the Session stands for; `project_id` is the same project under another id elsewhere. */
const NOT_CONTENT = {
  session_decisions: ["position", "retired_at", "text"],
  outstanding_items: ["position", "retired_at", "text"],
};
const ONLY = { knowledge_pages: ["title", "question"] };
/** Times that say a state is set: only whether there is one is content. */
export const STATE_TIMES = new Set(["voided_at", "reviewed_at", "last_confirmed_at"]);

export const contentColumns = (table) =>
  ONLY[table] ??
  projectDataExportTableColumns[table].filter(
    (column) =>
      !["id", "project_id", ...WRITE_TIMES, ...(LOCAL_DERIVED_FIELDS[table] ?? []), ...(NOT_CONTENT[table] ?? [])].includes(column),
  );

/** The content of a row as one string. JavaScript only: the truth never asks a trigger. */
export const contentOf = (table, row) =>
  JSON.stringify(contentColumns(table).map((c) => (STATE_TIMES.has(c) ? (row[c] ?? null) !== null : (row[c] ?? null))));

/** References a permanent deletion empties while the row stays: emptying one is not a change. */
export const CLEARED = {
  knowledge: ["session_id"],
  session_decisions: ["knowledge_id", "review_request_id"],
};
export const CLEARED_PAIR = { knowledge: ["last_confirmed_session_id", "last_confirmed_at"] };

/** Whether two contents are apart only by references one side has empty, as after a permanent deletion there. */
export function sameButCleared(table, left, right) {
  const [x, y] = [JSON.parse(left), JSON.parse(right)];
  const cleared = [...(CLEARED[table] ?? []), ...(CLEARED_PAIR[table] ?? [])];
  const isEmpty = (value) => value === null || value === false;
  return contentColumns(table).every((column, index) => x[index] === y[index] || (cleared.includes(column) && (isEmpty(x[index]) || isEmpty(y[index]))));
}

/** The condition of the update trigger. `next` and `past` give the SQL of a column's new and old value. */
export function changedSql(table, { op = "IS NOT", clearing = "group", next = (c) => `NEW.${c}`, past = (c) => `OLD.${c}` } = {}) {
  const single = clearing === "none" ? [] : (CLEARED[table] ?? []);
  const pair = clearing === "none" ? [] : (CLEARED_PAIR[table] ?? []);
  const differs = (c) =>
    STATE_TIMES.has(c) ? `(${next(c)} IS NULL) ${op} (${past(c)} IS NULL)` : `${next(c)} ${op} ${past(c)}`;
  const terms = contentColumns(table)
    .filter((c) => !single.includes(c) && !pair.includes(c))
    .map(differs);
  for (const c of single) terms.push(`(${differs(c)} AND ${next(c)} IS NOT NULL)`);
  if (pair.length > 0) {
    const [session, at] = pair;
    const emptied = `${next(session)} IS NULL AND ${next(at)} IS NULL`;
    const cleared = clearing === "null-is-clearing" ? emptied : `${past(session)} IS NOT NULL AND ${emptied}`;
    terms.push(`((${differs(session)} OR ${differs(at)}) AND NOT (${cleared}))`);
  }
  return terms.join("\n      OR ");
}
