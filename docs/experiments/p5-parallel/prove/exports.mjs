// exports.mjs <root A> <root B> <core|storage>: the public surface of two builds. Every declaration the package's index
// reaches is compared by its text, every exported value also by what it is at run time.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [rootA, rootB, name] = process.argv.slice(2);
const ts = createRequire(join(rootA, "package.json"))("typescript");

/** The declaration as text, whichever file it is in and whichever order the compiler prints a union in. */
const spelled = (declarations) =>
  declarations
    .map((declaration) =>
      declaration
        .getText()
        .replace(/import\("[^"]*\/([^"/]+)"\)/g, 'import("$1")')
        .replace(/\s+/g, " ")
        .replace(/"[^"]*"(?: \| "[^"]*")+/g, (union) => union.split(" | ").sort().join(" | ")),
    )
    .join("|");
const valueText = (value) => {
  if (value === undefined) return "";
  if (typeof value === "function") return `function of ${value.length}`;
  if (typeof value !== "object") return String(value);
  return JSON.stringify(value, (_, inner) => {
    if (inner instanceof Set || inner instanceof Map) return [...inner];
    return typeof inner === "bigint" ? `${inner}n` : inner;
  });
};

async function surface(root) {
  const dist = join(root, "packages", name, "dist");
  const index = join(dist, "index.d.ts");
  const program = ts.createProgram([index], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ESNext,
    skipLibCheck: true,
    types: ["node"],
    typeRoots: [join(root, "node_modules/@types")],
  });
  const checker = program.getTypeChecker();
  const values = await import(pathToFileURL(join(dist, "index.js")).href);
  const found = new Map();
  const seen = new Set();
  const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(index)));
  const queue = exported.map((symbol) => [symbol.name, symbol]);
  while (queue.length > 0) {
    let [label, symbol] = queue.pop();
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (found.has(label) && seen.has(symbol)) continue;
    const own = (symbol.declarations ?? []).filter((d) =>
      d.getSourceFile().fileName.includes(`/packages/${name}/dist/`),
    );
    if (own.length === 0) continue;
    // Two hidden types of one name are both kept: the texts are joined in order.
    const text = `${spelled(own)} = ${valueText(values[label])}`;
    found.set(label, [...new Set([...(found.get(label) ?? []), text])].sort());
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const walk = (node) => {
      const within = node.parent;
      if (
        ts.isIdentifier(node) &&
        (ts.isTypeReferenceNode(within) ||
          ts.isExpressionWithTypeArguments(within) ||
          ts.isImportTypeNode(within) ||
          ts.isTypeQueryNode(within))
      ) {
        const named = checker.getSymbolAtLocation(node);
        if (named && !(named.flags & ts.SymbolFlags.TypeParameter)) queue.push([`uses ${node.text}`, named]);
      }
      ts.forEachChild(node, walk);
    };
    own.forEach(walk);
  }
  return found;
}

const [a, b] = [await surface(rootA), await surface(rootB)];
const same = (label) => JSON.stringify(a.get(label)) === JSON.stringify(b.get(label));
const different = [...new Set([...a.keys(), ...b.keys()])].filter((label) => !same(label));
console.log(`${name}: ${a.size} and ${b.size} declarations, ${different.length} different`);
for (const label of different) console.log(`  ${label}`);
process.exitCode = different.length ? 1 : 0;
