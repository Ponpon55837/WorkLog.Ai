// cards.mjs <root>: the cards that empty the list of cross-domain uses of a moved and built tree, as Markdown.
//
// An entry is one use the boundary scanner refuses. An S card moves the symbols one file provides to a home their users
// may import, an R card rewrites the uses of one reader. waves.mjs says which of them can be done together.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];

const ts = createRequire(join(root, "package.json"))("typescript");
const { openSchema, scanRepository } = await import(
  pathToFileURL(join(root, "scripts/storage-boundaries/scan.mjs")).href
);
const source = join(root, "packages/storage/src");
const schema = await openSchema();
const { keys, files } = scanRepository(root, undefined, schema);
schema.close();

const add = (map, key, value) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(value);
const pathOf = new Map([...files.keys()].map((file) => [basename(file), file]));
const entries = [...keys].map((key) => {
  const [kind, reader, third, fourth] = key.split(" ");
  const entry = { kind, reader: pathOf.get(reader) };
  if (kind === "sql") return { ...entry, mode: third, target: fourth };
  return { ...entry, target: kind === "import" ? pathOf.get(fourth) : third };
});
const imports = entries.filter(({ kind }) => kind === "import");
const sql = entries.filter(({ kind }) => kind === "sql");

// ---------------------------------------------------------------- the symbols each refused import takes

const trees = new Map(
  [...files.keys()].map((file) => [
    file,
    ts.createSourceFile(file, readFileSync(join(source, file), "utf8"), ts.ScriptTarget.Latest, true),
  ]),
);
const taken = new Map(); // "importer>target" -> symbols
for (const [file, tree] of trees)
  for (const node of tree.statements) {
    const from = node.moduleSpecifier?.text;
    if (!from?.startsWith(".")) continue;
    const target = posix.join(posix.dirname(file), from).replace(/\.js$/, ".ts");
    const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
    for (const { propertyName, name } of names?.elements ?? []) {
      const symbol = (propertyName ?? name).text;
      add(taken, `${file}>${target}`, symbol);
    }
  }
const declaredAs = (file, symbol) => {
  const node = trees.get(file).statements.find((statement) => {
    const declared = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
    return declared.some(({ name }) => name?.getText() === symbol);
  });
  if (!node) return "re-export";
  return ts.isClassDeclaration(node) ? "class" : "other";
};

// ---------------------------------------------------------------- the cards

const producers = new Map();
const readers = new Map();
const readerOf = (file) =>
  readers.get(file) ?? readers.set(file, { column: 0, write: 0, import: 0, needs: new Set() }).get(file);
for (const { reader, target } of imports) {
  const card = readerOf(reader);
  card.import += 1;
  // A class stays where it is: the reader names the part it needs.
  for (const symbol of [...(taken.get(`${reader}>${target}`) ?? [])].filter((s) => declaredAs(target, s) !== "class")) {
    card.needs.add(target);
    const producer = producers.get(target) ?? { symbols: new Set(), readers: new Set() };
    producer.symbols.add(symbol);
    producer.readers.add(reader);
    producers.set(target, producer);
  }
}
for (const { reader, mode, target } of sql) {
  const card = readerOf(reader);
  card[mode === "write" ? "write" : "column"] += 1;
  card.needs.add("欄位檔");
}
const size = (card) => card.column + card.write + card.import;
const queue = [...readers].sort(([a, x], [b, y]) => size(y) - size(x) || (a < b ? -1 : 1));
const total = queue.reduce((sum, [, card]) => sum + size(card), 0);

const producerRows = [...producers].sort(([a], [b]) => (a < b ? -1 : 1));
const nameOf = new Map(producerRows.map(([file], index) => [file, `S${index + 1}`]));

// ---------------------------------------------------------------- the answer

const table = (head, align, rows) => [head, align, ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
console.log(`# 清空跨領域存取的卡

- 全部筆數：${entries.length}；這些卡處理 ${total} 筆，其餘是 \`store.ts\` 的回呼。
- 搬符號的卡 ${producers.size} 張，改用法的卡 ${queue.length} 張；只動欄位的有 ${queue.filter(([, card]) => !(card.write || card.import)).length} 張。
- 哪些能同時做看 \`waves.md\`。

## 搬符號的卡

${table(
  ["卡", "改的檔", "搬出的符號", "等它的卡"],
  ["---", "---", "---", "---:"],
  producerRows.map(([file, { symbols, readers: waiting }]) => [
    nameOf.get(file),
    `\`${file}\`＋新家`,
    [...symbols].sort().join(" "),
    waiting.size,
  ]),
)}

## 改用法的卡

${table(
  ["卡", "唯一檔案", "筆數", "欄位", "寫", "匯入", "要先有"],
  ["---", "---", "---:", "---:", "---:", "---:", "---"],
  queue.map(([file, card], index) => [
    `R${index + 1}`,
    `\`${file}\``,
    size(card),
    card.column,
    card.write,
    card.import,
    [...card.needs].map((need) => nameOf.get(need) ?? need).join("、") || "無",
  ]),
)}`);
