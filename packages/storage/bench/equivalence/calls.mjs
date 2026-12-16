/**
 * The store calls a piece of code makes, read from its syntax tree: the structure the coverage of the read-paths baseline
 * is checked by (coverage.mjs). A call is a signature `method(positional;keys)`: the method, how many arguments are not
 * an object literal, and the sorted names of the parameters of the object literal (the pagination model, `page`/`cursor`,
 * and the scope, `projectId`/`from`/`to`, are among them). A property the code assigns on a service (the private flag a
 * baseline flips) is `set:name`. Parameter values are not part of a signature. O(size of the source).
 */
import ts from "typescript";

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

/**
 * The parameter names of an object literal, a spread of a parameter that was given an object literal included.
 * @param {ts.ObjectLiteralExpression} object
 * @param {Map<string, ts.Expression>} bound the arguments the parameters of the enclosing function were called with
 * @returns {string[]}
 */
function keysOf(object, bound) {
  return object.properties.flatMap((property) => {
    if (!ts.isSpreadAssignment(property)) return [nameOf(property.name) ?? "?"];
    const spread = ts.isIdentifier(property.expression) ? bound.get(property.expression.text) : undefined;
    return spread !== undefined && ts.isObjectLiteralExpression(spread) ? keysOf(spread, bound) : ["..."];
  });
}

/**
 * @param {readonly ts.Expression[]} args
 * @param {Map<string, ts.Expression>} bound
 */
function shapeOf(args, bound) {
  const object = args.find(ts.isObjectLiteralExpression);
  const keys = object === undefined ? [] : keysOf(object, bound);
  return `${args.filter((argument) => !ts.isObjectLiteralExpression(argument)).length};${keys.sort().join(",")}`;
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
    if (target === undefined || followed.has(name)) return;
    followed.add(name);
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
 * The signatures of the store calls of every Equivalence case, from the source text of its `base` and `branch` functions
 * (`Function.prototype.toString`), so a case that is built in a loop is read as it runs. A helper the case calls is
 * followed through `source`, the file the helpers are declared in.
 * @param {{ source: string, cases: ReadonlyArray<{ name: string, base: Function, branch: Function }> }} input
 * @returns {Map<string, Set<string>>}
 */
export function caseCalls({ source, cases }) {
  const functions = localFunctions(parseSource(source));
  return new Map(
    cases.map((entry) => [
      entry.name,
      new Set(
        [entry.base, entry.branch].flatMap((read) => [...signaturesOf(parseSource(`(${read.toString()})`), functions)]),
      ),
    ]),
  );
}
