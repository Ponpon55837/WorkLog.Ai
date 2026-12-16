import ts from "typescript";

/**
 * The case names of the read-paths baseline, read from the syntax tree of its source: the properties of the object
 * literals `cases` and `makeHeavyCases` return, whatever the layout of the file. O(size of the source).
 * It lives with the tests because only a test reads the baseline's source; the harness (`bench/equivalence`) needs no
 * parser, so a copy of the bench directory runs with no `typescript` to resolve.
 */
export function readPathsNames(source: string): string[] {
  const file = ts.createSourceFile("read-paths.bench.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = new Set<string>();
  const collect = (object: ts.ObjectLiteralExpression): void => {
    for (const property of object.properties) {
      const key = ts.isPropertyAssignment(property) ? property.name : undefined;
      if (key && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)))
        names.add(key.text);
    }
  };
  const visit = (node: ts.Node): void => {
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
  return [...names];
}
