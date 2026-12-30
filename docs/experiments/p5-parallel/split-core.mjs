// split-core.mjs <root>: packages/core/src/index.ts into one contracts file per domain, with an index that re-exports
// them. The domain of a declaration is the first word of its name that WORDS knows, or `shared`. That list is the input a
// person reads; the split itself follows from the names. Compare the builds with prove/exports.mjs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const WORDS = {
  "work-record": "session evidence diagram decision void finalize changed-file verification handoff timeline work",
  knowledge: "knowledge convention",
  "follow-up": "outstanding cleanup agent-review attention pending stalled",
  reporting: "report",
  insight: "graph hotspot insight risk",
  platform: "schema migration backup project-data database search restore sqlite upgrade deletion storage",
};
const root = process.argv[2];
const ts = createRequire(join(root, "package.json"))("typescript");
const source = join(root, "packages/core/src");
const tree = ts.createSourceFile(
  "index.ts",
  readFileSync(join(source, "index.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

const words = Object.entries(WORDS).flatMap(([domain, list]) => list.split(" ").map((word) => ({ domain, word })));
const domainOf = (name) => {
  const kebab = `-${name
    .replace(/_/g, "-")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()}`;
  const found = words
    .map(({ domain, word }) => ({ domain, word, at: kebab.search(new RegExp(`-${word}s?(ed)?(?=-|$)`)) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at || b.word.length - a.word.length);
  return found[0]?.domain ?? "shared";
};
const namesOf = (node) => {
  if (ts.isVariableStatement(node)) return node.declarationList.declarations.map(({ name }) => name.text);
  return node.name ? [node.name.text] : [];
};

const imported = new Map(); // name -> module
const kept = []; // the re-exports the index already has
const parts = new Map(); // domain -> declarations
const placeOf = new Map(); // name -> domain
/** Names the index declares although another file of core already does and is re-exported: the copy goes. */
const DOUBLE = new Set(["MAX_PROJECT_DATA_VALUE_LENGTH"]);
for (const node of tree.statements) {
  if (ts.isImportDeclaration(node)) {
    for (const { name } of node.importClause.namedBindings.elements) imported.set(name.text, node.moduleSpecifier.text);
    continue;
  }
  const names = namesOf(node);
  if (names.length === 0) {
    kept.push(node.getText());
    continue;
  }
  if (DOUBLE.has(names[0])) continue;
  // What is not exported goes with the first declaration that uses it.
  const hidden = !node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  const uses = new RegExp(`\\b${names[0]}\\b`);
  const user = hidden && tree.statements.find((other) => other !== node && uses.test(other.getText()));
  const domain = domainOf(user ? (namesOf(user)[0] ?? names[0]) : names[0]);
  for (const name of names) placeOf.set(name, domain);
  parts.set(domain, [...(parts.get(domain) ?? []), node]);
}

mkdirSync(join(source, "contracts"), { recursive: true });
for (const [domain, nodes] of parts) {
  const needs = new Map(); // module -> name -> used only as a type
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const place = placeOf.get(node.text);
      const module = imported.get(node.text);
      const from = place && place !== domain ? `./${place}.js` : module && `.${module}`;
      if (from) {
        const asType = ts.findAncestor(
          node,
          (up) =>
            (ts.isTypeNode(up) && !ts.isExpressionWithTypeArguments(up)) ||
            ts.isInterfaceDeclaration(up) ||
            ts.isTypeAliasDeclaration(up),
        );
        const names = needs.get(from) ?? needs.set(from, new Map()).get(from);
        names.set(node.text, (names.get(node.text) ?? true) && asType !== undefined);
      }
    }
    ts.forEachChild(node, visit);
  };
  nodes.forEach(visit);
  const imports = [...needs].sort().map(([from, names]) => {
    const allTypes = [...names.values()].every(Boolean);
    const list = [...names].sort().map(([name, type]) => (type && !allTypes ? `type ${name}` : name));
    return `import ${allTypes ? "type " : ""}{ ${list.join(", ")} } from "${from}";\n`;
  });
  const body = nodes.map((node) => node.getFullText().trim()).join("\n\n");
  writeFileSync(join(source, "contracts", `${domain}.ts`), `${imports.join("")}${imports.length ? "\n" : ""}${body}\n`);
  console.log(`${domain}\t${nodes.length}`);
}
const exports = [...parts.keys()].sort().map((domain) => `export * from "./contracts/${domain}.js";`);
writeFileSync(join(source, "index.ts"), `${[...kept, ...exports].join("\n")}\n`);
