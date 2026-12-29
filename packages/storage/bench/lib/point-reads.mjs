// The sites that read one row through a whole unique key: SQLite's own plan says so, so they need no scenario
// (docs/testing.md, "每一句查詢都有情境").
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import ts from "typescript";
import { bare, declarationOf, initializerOf } from "./call-sites.mjs";

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

/**
 * What a call of an exported function returns, asked of the build: the builders of SQL fragments are pure.
 * @param {ts.TypeChecker} checker
 * @param {ts.CallExpression} call
 * @returns {Promise<unknown>} undefined where it is not such a call, or an argument is known only at run time
 */
async function builtFragment(checker, call) {
  const declaration = declarationOf(checker, call.expression);
  if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.name) return undefined;
  const args = await Promise.all(call.arguments.map((argument) => constantValue(checker, argument)));
  if (args.includes(undefined)) return undefined;
  const source = declaration.getSourceFile().fileName;
  const built = source.replace(/([\\/])src([\\/])(.*)\.ts$/, "$1dist$2$3.js");
  if (built === source || source.endsWith(".d.ts")) return undefined;
  const exported = (await import(pathToFileURL(built).href))[declaration.name.text];
  return typeof exported === "function" ? exported(...args) : undefined;
}

/**
 * The string or number an expression always has; undefined where that depends on the run.
 * @param {ts.TypeChecker} checker
 * @param {ts.Expression} node
 * @returns {Promise<unknown>}
 */
async function constantValue(checker, node) {
  const expression = bare(node);
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (ts.isNumericLiteral(expression)) return Number(expression.text);
  if (ts.isTemplateExpression(expression)) {
    let text = expression.head.text;
    for (const span of expression.templateSpans) {
      const value = await constantValue(checker, span.expression);
      if (value === undefined) return undefined;
      text += String(value) + span.literal.text;
    }
    return text;
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [
      await constantValue(checker, expression.left),
      await constantValue(checker, expression.right),
    ];
    return typeof left === "string" && typeof right === "string" ? left + right : undefined;
  }
  if (ts.isCallExpression(expression)) return builtFragment(checker, expression);
  if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
  const value = initializerOf(checker, expression);
  return value && constantValue(checker, value);
}

/** Steps that hold other steps, or make the one row of a query without FROM, and read no table. */
const FRAME = /^(?:SCAN CONSTANT ROW|(?:CORRELATED )?SCALAR SUBQUERY \d+)$/;
const SEEK = /^SEARCH (\S+)(?: AS \S+)? USING (?:COVERING )?(?:INDEX (\S+)|(INTEGER PRIMARY KEY)) \((.*)\)$/;

/**
 * Whether every step of a statement's plan reads at most one row: a seek with every column of a unique index, or the
 * rowid, equal to one value. The plan writes `=?` for an `IN` or an `OR` of one column too, and for `IS NULL`, which a
 * unique index answers with any number of rows, so those texts are none. A write is never one, whatever its plan:
 * EXPLAIN QUERY PLAN lists neither the rows of an INSERT nor the work of a trigger.
 * @param {DatabaseSync} database holding the schema alone
 * @param {string} sql
 * @returns {boolean}
 */
export function readsOneRow(database, sql) {
  if (!/^\s*SELECT\b/i.test(sql) || /\b(?:IN|OR)\b/i.test(sql)) return false;
  const plan = /** @type {Array<{ detail: string }>} */ (
    /** @type {unknown} */ (database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all())
  );
  return plan.length > 0 && plan.every(({ detail }) => FRAME.test(detail) || seeksOneRow(database, sql, detail));
}

/** @param {DatabaseSync} database @param {string} sql @param {string} step */
function seeksOneRow(database, sql, step) {
  const [, , index, rowid, condition] = SEEK.exec(step) ?? [];
  if (rowid) return condition === "rowid=?";
  if (!index) return false;
  const columns = database
    .prepare(
      `SELECT c.name FROM sqlite_schema s JOIN pragma_index_list(s.tbl_name) l ON l.name = s.name AND l."unique" = 1
       JOIN pragma_index_info(s.name) c WHERE s.name = ? ORDER BY c.seqno`,
    )
    .all(index)
    .map(({ name }) => String(name));
  const comparedToNull = columns.some((column) => new RegExp(`\\b${column}\\s+IS\\b`, "i").test(sql));
  return columns.length > 0 && !comparedToNull && condition === columns.map((name) => `${name}=?`).join(" AND ");
}

/** `readsOneRow`; no for a text that asks for a table or column of an older schema. */
function readsOneRowNow(/** @type {DatabaseSync} */ database, /** @type {string} */ sql) {
  try {
    return readsOneRow(database, sql);
  } catch (error) {
    if (error instanceof Error && /^no such (?:table|column)/.test(error.message)) return false;
    throw error;
  }
}

/**
 * The keys of the sites that are point reads. A text that is known only at run time is none.
 * @param {import("./call-sites.mjs").Scan} scan
 * @returns {Promise<Set<string>>}
 */
export async function pointReads({ sites, checker }) {
  const { WorkIntelligenceStore } = await import(
    pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
  );
  const store = new WorkIntelligenceStore(":memory:");
  try {
    const found = new Set();
    for (const { key, sql, method } of sites) {
      const text = method === "prepare" && sql ? await constantValue(checker, sql) : undefined;
      if (typeof text === "string" && readsOneRowNow(store.databaseHandle, text)) found.add(key);
    }
    return found;
  } finally {
    store.close();
  }
}
