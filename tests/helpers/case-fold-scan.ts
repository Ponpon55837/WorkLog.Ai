import ts from "typescript";

const FOLDS = new Set(["toLowerCase", "toLocaleLowerCase", "toUpperCase", "toLocaleUpperCase"]);
const LOOKS = new Set(["includes", "indexOf", "lastIndexOf"]);
/** SQL that looks for a given text by SQLite's own idea of case; a pattern written out in the statement is no search. */
const SQL_SEARCH = /\binstr\s*\(\s*(?:LOWER|UPPER)\s*\(|\bLIKE\s+(?:[?$:@]|'%'\s*\|\||$)/i;

type Named = ts.FunctionDeclaration | ts.MethodDeclaration | ts.VariableDeclaration;

const isFunction = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** The outermost function around `node`, or `(module)`. */
function ownerOf(node: ts.Node): string {
  let owner = "(module)";
  for (let at: ts.Node | undefined = node; at; at = at.parent) {
    const named =
      ts.isFunctionDeclaration(at) ||
      ts.isMethodDeclaration(at) ||
      (ts.isVariableDeclaration(at) && isFunction(at.initializer));
    if (named) owner = (at as Named).name?.getText() ?? owner;
  }
  return owner;
}

/** What a function gives back: the body of a short arrow, or each `return` of its own. */
function resultsOf(body: ts.Node | undefined): ts.Expression[] {
  if (!body) return [];
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const results: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) results.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return results;
}

/** Whether a value was made by a fold of its own, given the names that hold one or return one. */
function isFolded(node: ts.Node, names: ReadonlySet<string>): boolean {
  const folded = (child: ts.Node) => isFolded(child, names);
  if (ts.isIdentifier(node)) return names.has(node.text);
  if (isFunction(node)) return resultsOf(node.body).some(folded);
  if (ts.isCallExpression(node)) {
    const { expression } = node;
    if (ts.isIdentifier(expression)) return names.has(expression.text);
    if (!ts.isPropertyAccessExpression(expression)) return false;
    return FOLDS.has(expression.name.text) || folded(expression.expression) || node.arguments.some(folded);
  }
  if (ts.isConditionalExpression(node)) return folded(node.whenTrue) || folded(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const passes = [
      ts.SyntaxKind.PlusToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(node.operatorToken.kind);
    return passes && (folded(node.left) || folded(node.right));
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.some((span) => folded(span.expression));
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(folded);
  if (ts.isPropertyAccessExpression(node)) return folded(node.expression);
  const inside =
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSpreadElement(node) ||
    ts.isElementAccessExpression(node);
  return inside && folded(node.expression);
}

/** The names of a file that hold a folded value, or a function that returns one, however many steps away. */
function foldedNames(tree: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (let before = -1; before < names.size;) {
    before = names.size;
    walk(tree, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        if (isFolded(node.initializer, names)) names.add(node.name.text);
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        if (resultsOf(node.body).some((result) => isFolded(result, names))) names.add(node.name.text);
      } else if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
        const { name } = node.initializer.declarations[0]!;
        if (ts.isIdentifier(name) && isFolded(node.expression, names)) names.add(name.text);
      }
    });
  }
  return names;
}

/** A list of whole words to choose from is no text to look in. */
const isWordList = (node: ts.Expression): boolean =>
  ts.isArrayLiteralExpression(node) || (ts.isParenthesizedExpression(node) && isWordList(node.expression));

/** The functions of a file that look for a text in another by a fold of case of their own, each with its kind once. */
export function ownCaseSearches(file: string, text: string): string[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = foldedNames(tree);
  const found = new Set<string>();
  walk(tree, (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      if (SQL_SEARCH.test(node.text)) found.add(`${ownerOf(node)} sql`);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const { expression: searched, name } = node.expression;
    if (!LOOKS.has(name.text) || isWordList(searched)) return;
    if ([searched, ...node.arguments].some((side) => isFolded(side, names))) found.add(`${ownerOf(node)} text`);
  });
  return [...found].sort();
}
