/*
 * Every place that decides something by whether a stored cell can be read, or by an answer made from one. Two kinds:
 *
 *   asked      it asks whether the text can be read: a condition, a `caseSql` with its three answers, a `withoutWord`
 *   reversed   it turns an answer made from a stored cell round: `!`, `every`, `NOT`, `NOT EXISTS`, `EXCEPT`, `<>`
 *
 * What is possible and what is sure change places under a reversal, which is how "nobody can read it" became "all of
 * them", "none of them" or "no need to look" (two-answers.test.ts).
 */
import { globSync, readFileSync } from "node:fs";
import ts from "typescript";
import { walk, type Source } from "./stored-read-scan.js";

export interface DecisionPlace {
  readonly place: string;
  readonly asked: number;
  readonly reversed: number;
  readonly code: readonly string[];
}

/** What reads a cell in TypeScript or in SQL: an expression over one of these says something of a stored text. */
const READS =
  /\b(?:decode|withoutWord|read(?:ChangedFiles|Verification|Sections|EventDetails)|parseStoredSections|(?:stored|indexed|throughIndex|details)CaseSql|stored(?:Entries|Count)Sql|citesSessionsSql|changedFilesConfirmedSql|rowVerificationSql|indexedVerificationSql|verificationStateSql|(?:row|session)NotInProgressSql|statesSql|SESSION_TEXT_UNREADABLE_SQL)\b/u;
/** The word, and the mark of a basis of which only a part is known (`ReviewBasis.unknown`). */
const UNREADABLE = /unreadable|(?<!LEVEL|common)\.unknown\b/iu;
const EXPRESSION = /^(?:stored|indexed|throughIndex|details)CaseSql$/u;
const ENTRIES = /^(?:stored(?:Entries|Count)Sql|citesSessionsSql|withoutWord)$/u;
const LOGICAL = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);
const TURNED = /\b(?:NOT EXISTS|NOT IN|NOT \(|NOT \$\{|EXCEPT|<>|IS NOT 1|IS 0)/gu;

/** The scripts of a component as one source, and its template as text. */
function partsOf({ file, text }: Source): { script: string; template: string } {
  if (!file.endsWith(".vue")) return { script: text, template: "" };
  const script = [...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gu)].map(([, body]) => body!).join("\n");
  return { script, template: /<template>([\s\S]*)<\/template>/u.exec(text)?.[1] ?? "" };
}

export function decidingSources(root: string): Source[] {
  return ["packages/*/src/**/*.ts", "apps/{server,mcp,web}/src/**/*.{ts,vue}"]
    .flatMap((pattern) => globSync(pattern, { cwd: root }))
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !/\.d\.ts$|\/(?:i18n|locales)\/|-text\.ts$|\/schema-migrations\.ts$/u.test(file))
    .sort()
    .map((file) => ({ file, text: readFileSync(`${root}/${file}`, "utf8") }));
}

/** Whether `node` is the outermost of the conditions it stands in, so that one condition counts once. */
function isOutermost({ parent }: ts.Node): boolean {
  if (ts.isParenthesizedExpression(parent)) return isOutermost(parent);
  if (ts.isBinaryExpression(parent)) return !LOGICAL.has(parent.operatorToken.kind);
  return !ts.isIfStatement(parent) && !ts.isConditionalExpression(parent);
}

/** What `isAsked` and `turnsRound` look at. */
const LOOKED_AT = new Set([
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.TemplateExpression,
]);

function isAsked(node: ts.Node, textOf: (part: ts.Node) => string): boolean {
  const names = (part: ts.Node) => UNREADABLE.test(textOf(part));
  if (ts.isCallExpression(node))
    return EXPRESSION.test(textOf(node.expression)) || ENTRIES.test(textOf(node.expression));
  if (ts.isIfStatement(node)) return names(node.expression);
  if (ts.isConditionalExpression(node))
    return [node.condition, ...[node.whenTrue, node.whenFalse].filter(ts.isStringLiteral)].some(names);
  if (ts.isCaseClause(node)) return names(node.expression);
  if (!ts.isBinaryExpression(node) || !isOutermost(node)) return false;
  if (LOGICAL.has(node.operatorToken.kind)) return names(node.left);
  return /^[!=]==$/u.test(textOf(node.operatorToken)) && names(node);
}

const isYesOrNo = (node: ts.Node): boolean =>
  (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) ||
  (ts.isBinaryExpression(node) &&
    (LOGICAL.has(node.operatorToken.kind) || /^(?:[!=]==|[<>]=?)$/u.test(node.operatorToken.getText())));

/** What answers from a stored cell, by name: the functions that say yes or no, and the SQL kept under a name. */
function answersOf(sources: readonly Source[]): RegExp {
  const names = new Set<string>();
  const sql = new Set<string>();
  for (const source of sources.filter(({ file }) => file.startsWith("packages/storage/")))
    walk(source, (node, owner) => {
      if (ts.isVariableDeclaration(node) && /^[A-Z]\w+_SQL$/u.test(node.name.getText()) && READS.test(node.getText()))
        sql.add(node.name.getText());
      if (!ts.isFunctionLike(node)) return;
      const body = ts.isArrowFunction(node) ? node.body : undefined;
      const isAnswer = node.type?.getText() === "boolean" || (body !== undefined && isYesOrNo(body));
      const name = owner.split(".").at(-1)!;
      if (isAnswer && /^[a-z]\w{5,}$/u.test(name) && READS.test(node.getText())) names.add(name);
    });
  return new RegExp(`\\b(?:(?:${[...names].join("|")})\\(|(?:${[...sql].join("|")})\\b)`, "u");
}

function turnsRound(node: ts.Node, textOf: (part: ts.Node) => string, answers: RegExp): number {
  const isAnswer = (text: string) => READS.test(text) || answers.test(text);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return Number(isAnswer(textOf(node.operand)));
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    return Number(node.expression.name.text === "every" && isAnswer(textOf(node)));
  if (!ts.isTemplateExpression(node)) return 0;
  const text = textOf(node);
  return [...text.matchAll(TURNED)].filter(({ index }) => {
    const around = text.slice(Math.max(0, index - 80), index + 240);
    return [...around.matchAll(/\$\{([^}]*)\}?/gu)].some(([, inside]) => isAnswer(inside!));
  }).length;
}

export function scanDecisions(sources: readonly Source[]): DecisionPlace[] {
  const found = new Map<string, { asked: number; reversed: number; code: string[] }>();
  const add = (place: string, kind: "asked" | "reversed", count: number, code: string) => {
    const entry = found.get(place) ?? { asked: 0, reversed: 0, code: [] };
    found.set(place, entry);
    entry[kind] += count;
    entry.code.push(code.replace(/\s+/gu, " ").slice(0, 220));
  };
  const answers = answersOf(sources);
  const textOf = (part: ts.Node) => part.getText();
  for (const each of sources) {
    const { script, template } = partsOf(each);
    const name = each.file.replace(/^packages\/storage\/src\//u, "").replace("/src/", "/");
    walk(script === each.text ? each : { file: `${each.file}.ts`, text: script }, (node, owner) => {
      if (!LOOKED_AT.has(node.kind)) return;
      if (isAsked(node, textOf)) add(`${name} ${owner}`, "asked", 1, textOf(node));
      const turned = turnsRound(node, textOf, answers);
      if (turned > 0) add(`${name} ${owner}`, "reversed", turned, textOf(node));
    });
    for (const [condition] of template.matchAll(/(?:v-if|v-else-if|v-show|:\S+)="[^"]*unreadable[^"]*"/giu))
      add(`${name} <template>`, "asked", 1, condition);
  }
  return [...found].map(([place, entry]) => ({ place, ...entry }));
}
