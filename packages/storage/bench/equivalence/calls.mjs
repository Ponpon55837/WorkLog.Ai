/**
 * The store calls a piece of code makes, read from its syntax tree: the structure the coverage of the read-paths baseline
 * is checked by (coverage.mjs). A call is a signature `method(positional;name=value,...)`: the method, the arguments that
 * are not an object literal, and the sorted parameters of the object literal, each with its literal value (`period="week"`
 * and `period="year"` are two calls). A value that is not a literal is `?`: only the data decides it, so no claim can be
 * proven on it. A property the code assigns on a service (the private flag a baseline flips) is `set:name`. O(size of the
 * source).
 */
import ts from "typescript";

/** The property a case's projection keeps what it reads after the window in (cases.mjs, `windowed`). */
const LATER = "later";

/** The receivers of store calls: `store`, `benchStore`, `worstText.store`, `reader`. */
const STORE_RECEIVER = /(?:^|\.)(?:\w*[sS]tore|reader)$/;

/**
 * @param {ts.Node | undefined} node
 * @returns {string | undefined}
 */
function nameOf(node) {
  return node !== undefined &&
    (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

/**
 * @param {string} text
 * @returns {ts.SourceFile}
 */
export function parseSource(text) {
  return ts.createSourceFile("source.mjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}

/** @typedef {ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression} FunctionNode */

/**
 * The functions a file declares by name, so a call of one is followed into its body.
 * @param {ts.SourceFile} file
 * @returns {Map<string, FunctionNode>}
 */
export function localFunctions(file) {
  /** @type {Map<string, FunctionNode>} */
  const found = new Map();
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) found.set(node.name.text, node);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      found.set(node.name.text, node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** What stands for a value that is not a literal: the call is made with something only the data decides. */
export const NOT_LITERAL = "?";

/**
 * A literal value as text, or `?` for anything else. An identifier bound to a literal argument of a followed helper is that
 * literal; a negative number and a template without substitutions are literals too.
 * @param {ts.Expression} node
 * @param {Map<string, ts.Expression>} bound
 * @returns {string}
 */
function valueOf(node, bound) {
  if (ts.isParenthesizedExpression(node)) return valueOf(node.expression, bound);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return JSON.stringify(node.text);
  if (ts.isNumericLiteral(node)) return node.text;
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  )
    return `-${node.operand.text}`;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (ts.isIdentifier(node) && node.text === "undefined") return "undefined";
  const argument = ts.isIdentifier(node) ? bound.get(node.text) : undefined;
  return argument !== undefined && argument !== node ? valueOf(argument, new Map()) : NOT_LITERAL;
}

/**
 * The parameters of an object literal as `name=value`, a spread of a parameter that was given an object literal included.
 * @param {ts.ObjectLiteralExpression} object
 * @param {Map<string, ts.Expression>} bound the arguments the parameters of the enclosing function were called with
 * @returns {string[]}
 */
function parametersOf(object, bound) {
  return object.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property)) {
      const spread = ts.isIdentifier(property.expression) ? bound.get(property.expression.text) : undefined;
      return spread !== undefined && ts.isObjectLiteralExpression(spread) ? parametersOf(spread, bound) : [`...=?`];
    }
    const name = nameOf(property.name) ?? "?";
    if (ts.isShorthandPropertyAssignment(property)) {
      const argument = bound.get(property.name.text);
      return [`${name}=${argument === undefined ? NOT_LITERAL : valueOf(argument, new Map())}`];
    }
    return [`${name}=${ts.isPropertyAssignment(property) ? valueOf(property.initializer, bound) : NOT_LITERAL}`];
  });
}

/**
 * @param {readonly ts.Expression[]} args
 * @param {Map<string, ts.Expression>} bound
 */
function shapeOf(args, bound) {
  const object = args.find(ts.isObjectLiteralExpression);
  const positional = args.filter((argument) => !ts.isObjectLiteralExpression(argument));
  const parameters = object === undefined ? [] : parametersOf(object, bound);
  return `${positional.map((argument) => valueOf(argument, bound)).join(",")};${parameters.sort().join(",")}`;
}

/**
 * The signatures of the store calls in `node`, following calls of the file's own functions (and functions passed by name)
 * with the arguments they were given.
 * @param {ts.Node} node
 * @param {Map<string, FunctionNode>} functions
 * @param {Map<string, ts.Expression>} [bound]
 * @param {Set<string>} [followed]
 * @returns {Set<string>}
 */
export function signaturesOf(node, functions, bound = new Map(), followed = new Set()) {
  /** @type {Set<string>} */
  const found = new Set();
  /** @param {string} name @param {readonly ts.Expression[]} args */
  const follow = (name, args) => {
    const target = functions.get(name);
    // A helper is followed once per way it is called: the same helper with other literal arguments makes other calls.
    const key = `${name}(${args.map((argument) => valueOf(argument, bound)).join(",")})`;
    if (target === undefined || followed.has(key)) return;
    followed.add(key);
    /** @type {Map<string, ts.Expression>} */
    const inner = new Map();
    target.parameters.forEach((parameter, index) => {
      const argument = args[index];
      if (ts.isIdentifier(parameter.name) && argument !== undefined) inner.set(parameter.name.text, argument);
    });
    for (const signature of signaturesOf(target, functions, inner, followed)) found.add(signature);
  };
  /** @param {ts.Node} child */
  const visit = (child) => {
    // A `later` closure is what a case reads after the window, so it is never part of the window's calls.
    if (ts.isPropertyAssignment(child) && nameOf(child.name) === LATER) return;
    if (ts.isCallExpression(child)) {
      const callee = child.expression;
      if (ts.isPropertyAccessExpression(callee) && STORE_RECEIVER.test(callee.expression.getText()))
        found.add(`${callee.name.text}(${shapeOf(child.arguments, bound)})`);
      else if (ts.isIdentifier(callee)) follow(callee.text, child.arguments);
      for (const argument of child.arguments) if (ts.isIdentifier(argument)) follow(argument.text, []);
    }
    if (
      ts.isBinaryExpression(child) &&
      child.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(child.left) &&
      /Service$/.test(child.left.expression.getText())
    )
      found.add(`set:${child.left.name.text}`);
    ts.forEachChild(child, visit);
  };
  if (ts.isIdentifier(node)) follow(node.text, []);
  visit(node);
  return found;
}

/**
 * The cases of the read-paths baseline and the signatures of their store calls, from its source: the properties of the
 * object literals `cases` and `makeHeavyCases` returns.
 * @param {string} source
 * @returns {Map<string, Set<string>>}
 */
export function readPathsCalls(source) {
  const file = parseSource(source);
  const functions = localFunctions(file);
  /** @type {Map<string, Set<string>>} */
  const cases = new Map();
  /** @param {ts.ObjectLiteralExpression} object */
  const collect = (object) => {
    for (const property of object.properties) {
      const name = ts.isPropertyAssignment(property) ? nameOf(property.name) : undefined;
      if (name !== undefined && ts.isPropertyAssignment(property))
        cases.set(name, signaturesOf(property.initializer, functions));
    }
  };
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (node.name.text === "cases" && ts.isObjectLiteralExpression(node.initializer)) collect(node.initializer);
      if (node.name.text === "makeHeavyCases" && ts.isArrowFunction(node.initializer)) {
        const body = ts.isParenthesizedExpression(node.initializer.body)
          ? node.initializer.body.expression
          : node.initializer.body;
        if (ts.isObjectLiteralExpression(body)) collect(body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return cases;
}

/**
 * The signatures of the store calls of every Equivalence case, from the source text of its `branch` function (the
 * candidate build is the one the endpoint mode measures; `Function.prototype.toString`), so a case that is built in a loop is
 * read as it runs, and the calls that run inside the window only (never a `later` closure). A helper the case calls is
 * followed through `source`, the file the helpers are declared in.
 * @param {{ source: string, cases: ReadonlyArray<{ name: string, branch: Function }> }} input
 * @returns {Map<string, Set<string>>}
 */
export function caseCalls({ source, cases }) {
  const functions = localFunctions(parseSource(source));
  return new Map(
    cases.map((entry) => [
      entry.name,
      new Set([...signaturesOf(parseSource(`(${entry.branch.toString()})`), functions)]),
    ]),
  );
}
