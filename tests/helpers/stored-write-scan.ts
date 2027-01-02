import ts from "typescript";
import { walk, type Source } from "./stored-read-scan.js";

/** The column an assignment gives a value, `$` for one that a substitution names. */
const assigned = (assignment: string): string => /^\s*(\$|\w+)/u.exec(assignment)?.[1] ?? "";

/** The columns an `UPDATE … SET` or an upsert gives a value. */
function assignedColumns(statement: string): string[] {
  const from = /\b(?:UPDATE\s+(?:OR\s+\w+\s+)?\S+(?:\s+AS\s+\w+)?|DO\s+UPDATE)\s+SET\s/u.exec(statement);
  if (!from) return [];
  const columns: string[] = [];
  let depth = 0;
  let assignment = "";
  for (const part of statement.slice(from.index + from[0].length).split(/([(),]|\bWHERE\b|\bFROM\b)/u)) {
    if (depth === 0 && [",", "WHERE", "FROM"].includes(part)) {
      columns.push(assigned(assignment));
      assignment = "";
      if (part !== ",") return columns;
      continue;
    }
    if (part === "(") depth += 1;
    if (part === ")") depth -= 1;
    assignment += part;
  }
  return [...columns, assigned(assignment)];
}

/** The whole text of a string or template, `$` for each substitution; the pieces of a template are seen with it. */
function wholeText(node: ts.Node): string {
  if (ts.isTemplateExpression(node))
    return node.head.text + node.templateSpans.map(({ literal }) => `$${literal.text}`).join("");
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : "";
}

const DELETION = /\bDELETE\s+FROM\s+(?:main\.)?(\$|\w+)/gu;
const STATEMENT = /\b(?:UPDATE|INSERT\s+INTO)\s+(?:OR\s+\w+\s+)?(\$|\w+)[^;]*/gu;

/** Every statement that deletes rows of `tables`, or of a table that it is told, by file, function and table. */
export function scanStoredDeletions(sources: readonly Source[], tables: ReadonlySet<string>): Map<string, number> {
  const found = new Map<string, number>();
  for (const source of sources) {
    const file = source.file.replace("packages/storage/src/", "");
    walk(source, (node, owner) => {
      for (const [, table = ""] of wholeText(node).matchAll(DELETION)) {
        if (table !== "$" && !tables.has(table)) continue;
        const key = `${file} ${owner} ${table}`;
        found.set(key, (found.get(key) ?? 0) + 1);
      }
    });
  }
  return found;
}

/**
 * Every statement that changes a stored cell of `columns`, or a column that it is told, by file, function, table and
 * column, with how often.
 */
export function scanStoredWrites(sources: readonly Source[], columns: ReadonlySet<string>): Map<string, number> {
  const found = new Map<string, number>();
  for (const source of sources) {
    const file = source.file.replace("packages/storage/src/", "");
    walk(source, (node, owner) => {
      const text = wholeText(node).replace(/--[^\n]*/gu, "");
      for (const [statement, table = ""] of text.matchAll(STATEMENT)) {
        for (const column of new Set(assignedColumns(statement))) {
          if (column !== "$" && !columns.has(column)) continue;
          const key = `${file} ${owner} ${table} ${column}`;
          found.set(key, (found.get(key) ?? 0) + 1);
        }
      }
    });
  }
  return found;
}
