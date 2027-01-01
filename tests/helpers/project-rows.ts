// The only place a test writes `projects.root_path` (the lint refuses the SQL elsewhere). The product stores
// `canonicalizeProjectRoot(root)` and looks a project up by it, so a root written raw is found on Linux and nowhere else.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

/** "as-written" is for a file as an older build or damage left it, and for a value the test refuses or measures. */
export type RootForm = "stored" | "as-written";

type Columns = Record<string, SQLInputValue>;

const rootAs = (root: SQLInputValue, form: RootForm): SQLInputValue =>
  form === "stored" ? canonicalizeProjectRoot(String(root)) : root;

function insertion(row: Columns, form: RootForm): { into: string; values: SQLInputValue[] } {
  const columns = Object.keys(row);
  return {
    into: `INSERT INTO projects (${columns.join(", ")})`,
    values: columns.map((column) => (column === "root_path" ? rootAs(row[column]!, form) : row[column]!)),
  };
}

/** Inserts exactly these columns. */
export function insertProject(db: DatabaseSync, row: Columns, form: RootForm = "stored"): void {
  const { into, values } = insertion(row, form);
  db.prepare(`${into} VALUES (${values.map(() => "?").join(", ")})`).run(...values);
}

/** The same as SQL text, values included, for a process that is handed the statement. */
export function projectInsertSql(row: Columns, form: RootForm = "stored"): string {
  const { into, values } = insertion(row, form);
  const literal = (value: SQLInputValue) => (value === null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`);
  return `${into} VALUES (${values.map(literal).join(", ")})`;
}

/** Moves the project `id`, or every project, in one statement with the columns in `also`. Returns the rows changed. */
export function setProjectRoot(
  db: DatabaseSync,
  root: string,
  { id, also = {}, form = "stored" }: { id?: string; also?: Columns; form?: RootForm } = {},
): number {
  const assignments = ["root_path", ...Object.keys(also)].map((column) => `${column} = ?`).join(", ");
  const where = id === undefined ? "" : " WHERE id = ?";
  const values = [rootAs(root, form), ...Object.values(also), ...(id === undefined ? [] : [id])];
  return Number(db.prepare(`UPDATE projects SET ${assignments}${where}`).run(...values).changes);
}

/**
 * SQL that lengthens stored roots where they stand, for a write under the product's feet or a damaged spelling. `suffix`
 * is written into the text, as it stands, so it can be handed to another process.
 */
export function appendToRootSql(suffix: string): string {
  return `UPDATE projects SET root_path = root_path || '${suffix.replaceAll("'", "''")}'`;
}
