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
const { openSchema, scanRepository, tableDomain } = await import(
  pathToFileURL(join(root, "scripts/storage-boundaries/scan.mjs")).href
);
const source = join(root, "packages/storage/src");
const schema = await openSchema();
const { keys, files, places, shared, unread: allUnread } = scanRepository(root, undefined, schema);
// Platform rebuilds every table: what it cannot be seen to do with text of its own is no matter of a card.
const unread = allUnread.filter((one) => one.of !== "platform" || !one.isOwn);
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
const wiring = entries.filter(({ kind }) => kind === "wiring").length;
if (total + wiring !== entries.length)
  throw new Error(`${entries.length - wiring} entries to clear, but the cards hold ${total}`);

const producerRows = [...producers].sort(([a], [b]) => (a < b ? -1 : 1));
const nameOf = new Map(producerRows.map(([file], index) => [file, `S${index + 1}`]));

// ---------------------------------------------------------------- SQL nobody could read
/** The columns of other domains a statement names: it may read them, and no card counts them. */
const DOMAINS = new Set(["work-record", "knowledge", "follow-up", "reporting", "insight"]);
const mayRead = ({ file, pieces = [] }) => {
  const text = pieces.join("\n");
  const names = (word) => new RegExp(`(\\b|_)${word}(\\b|_)`).test(text);
  return [...schema.tables]
    .filter(([name]) => DOMAINS.has(tableDomain(name)) && tableDomain(name) !== places.get(file)?.value && names(name))
    .flatMap(([name, columns]) =>
      [...columns]
        .filter(([column, isPublic]) => !isPublic && new RegExp(`\\b${column}\\b`).test(text))
        .map(([column]) => `${name}.${column}`),
    );
};
const cardOf = new Map(queue.map(([file], index) => [file, `R${index + 1}`]));
const cardsOf = (file) => [nameOf.get(file), cardOf.get(file)].filter(Boolean);
/** A file of a domain without a card may still need one: the columns say what to look for. */
const cardSaid = (one) => {
  const judged = DOMAINS.has(places.get(one.file)?.value);
  return cardsOf(one.file).join("、") || (judged && mayRead(one).length > 0 ? "**先看要不要開卡**" : "沒有卡");
};
const order = (one) => ["R", "*", "沒"].findIndex((mark) => cardSaid(one).replace(/^S/, "R").startsWith(mark));
const firstRead = (file) => unread.filter((one) => one.file === file).length || "";

// ---------------------------------------------------------------- the answer

const table = (head, align, rows) => [head, align, ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
console.log(`# 清空跨領域存取的卡

- **真正要清的：${total} 筆**，都在這些卡裡。
- 另有 \`store.ts\` 的回呼（wiring）${wiring} 筆：組裝層的本分，不必清，只減不增。
- 另有共用檔 ${shared.size} 筆：職責就是走遍每張表的 base 檔，不必清，只減不增。
- 搬符號的卡 ${producers.size} 張，改用法的卡 ${queue.length} 張；只動欄位的有 ${queue.filter(([, card]) => !(card.write || card.import)).length} 張。
- 哪些能同時做看 \`waves.md\`。

## 開工前先看：工具看不到的 SQL，${unread.length} 句

另有 ${allUnread.length - unread.length} 句是 platform 自己寫的，不用清，也不在這裡；\`check.mjs --report\` 逐句列出。

這些句子讀寫什麼，工具不知道，所以卡的筆數沒有算進去。做到那張卡時，先打開這幾行自己看。「可能讀到」是句子裡出現名字的別領域欄位，會多列，也可能漏。

${table(
  ["檔案與行", "卡", "可能讀到"],
  ["---", "---", "---"],
  unread
    .toSorted((a, b) => order(a) - order(b) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
    .map((one) => [`\`${one.file}:${one.line}\``, cardSaid(one), mayRead(one).join(" ") || "—"]),
)}

## 搬符號的卡

${table(
  ["卡", "改的檔", "先看幾句", "搬出的符號", "等它的卡"],
  ["---", "---", "---:", "---", "---:"],
  producerRows.map(([file, { symbols, readers: waiting }]) => [
    nameOf.get(file),
    `\`${file}\`＋新家`,
    firstRead(file),
    [...symbols].sort().join(" "),
    waiting.size,
  ]),
)}

## 改用法的卡

${table(
  ["卡", "唯一檔案", "先看幾句", "筆數", "欄位", "寫", "匯入", "要先有"],
  ["---", "---", "---:", "---:", "---:", "---:", "---:", "---"],
  queue.map(([file, card], index) => [
    `R${index + 1}`,
    `\`${file}\``,
    firstRead(file),
    size(card),
    card.column,
    card.write,
    card.import,
    [...card.needs].map((need) => nameOf.get(need) ?? need).join("、") || "無",
  ]),
)}`);
