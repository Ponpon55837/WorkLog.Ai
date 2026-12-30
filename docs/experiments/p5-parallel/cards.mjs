// cards.mjs <root>: the cards that empty the list of cross-domain uses of a moved and built tree, as Markdown.
//
// An entry is one use the boundary scanner refuses. Each entry has two halves: the producer publishes a symbol or a
// column and keeps a re-export (wave 1), then the reader takes it from there (wave 2). A card is all halves of one file,
// so inside a wave two cards never write the same file. The wave count without halves is there to compare: cards that
// share a file are an edge, the waves are a colouring (DSATUR, O(n²)), and no colouring beats the most wanted file.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
/** Columns every domain may name as they are; the ruling is a person's. `--none` counts them as entries too. */
const PUBLIC = new Set(process.argv.includes("--none") ? [] : ["sessions.title", "knowledge.title"]);

const ts = createRequire(join(root, "package.json"))("typescript");
const { openSchema, scan } = await import(pathToFileURL(join(root, "scripts/storage-boundaries/scan.mjs")).href);
const source = join(root, "packages/storage/src");
const schema = await openSchema();
const { keys, files } = scan(source, schema);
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
const sql = entries.filter(({ kind, target }) => kind === "sql" && !PUBLIC.has(target));

// ---------------------------------------------------------------- the symbols each refused import takes

const trees = new Map(
  [...files.keys()].map((file) => [
    file,
    ts.createSourceFile(file, readFileSync(join(source, file), "utf8"), ts.ScriptTarget.Latest, true),
  ]),
);
const taken = new Map(); // "importer>target" -> symbols
const importers = new Map(); // "target#symbol" -> files
for (const [file, tree] of trees)
  for (const node of tree.statements) {
    const from = node.moduleSpecifier?.text;
    if (!from?.startsWith(".")) continue;
    const target = posix.join(posix.dirname(file), from).replace(/\.js$/, ".ts");
    const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
    for (const { propertyName, name } of names?.elements ?? []) {
      const symbol = (propertyName ?? name).text;
      add(taken, `${file}>${target}`, symbol);
      add(importers, `${target}#${symbol}`, file);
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
  readers.get(file) ?? readers.set(file, { column: 0, star: 0, write: 0, import: 0, needs: new Set() }).get(file);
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
  const star = target.endsWith("*");
  card[mode === "write" ? "write" : star ? "star" : "column"] += 1;
  if (!star) card.needs.add("欄位檔");
}
const size = (card) => card.column + card.star + card.write + card.import;
const queue = [...readers].sort(([a, x], [b, y]) => size(y) - size(x) || (a < b ? -1 : 1));
const total = queue.reduce((sum, [, card]) => sum + size(card), 0);

const producerRows = [...producers].sort(([a], [b]) => (a < b ? -1 : 1));
const nameOf = new Map(producerRows.map(([file], index) => [file, `S${index + 1}`]));

// ---------------------------------------------------------------- what it would be without halves

const testFiles = readdirSync(join(root, "tests"), { recursive: true, encoding: "utf8" })
  .filter((file) => /\.(ts|mjs)$/.test(file))
  .map((file) => [`tests/${file}`, readFileSync(join(root, "tests", file), "utf8")]);
const whole = new Map(); // job -> files it writes
for (const { reader, target } of imports)
  for (const symbol of taken.get(`${reader}>${target}`) ?? []) {
    const kind = declaredAs(target, symbol);
    if (kind === "class") {
      add(whole, `read ${reader}`, reader);
      continue;
    }
    const job = `home ${target}`;
    for (const file of [target, reader, ...importers.get(`${target}#${symbol}`)]) add(whole, job, file);
    if (kind === "other")
      for (const [file, text] of testFiles)
        if (text.includes(`/${basename(target, ".ts")}.js`) && new RegExp(`\\b${symbol}\\b`).test(text))
          add(whole, job, file);
  }
for (const { kind, reader } of entries) if (kind === "sql") add(whole, `read ${reader}`, reader);
const wanted = new Map();
for (const [job, written] of whole) for (const file of written) add(wanted, file, job);
const beside = new Map(
  [...whole].map(([job, written]) => [
    job,
    new Set([...written].flatMap((file) => [...wanted.get(file)]).filter((other) => other !== job)),
  ]),
);
const colour = new Map();
while (colour.size < whole.size) {
  const near = (job) => new Set([...beside.get(job)].map((other) => colour.get(other)).filter((c) => c !== undefined));
  const next = [...whole.keys()]
    .filter((job) => !colour.has(job))
    .reduce((a, b) => {
      const by = near(b).size - near(a).size || beside.get(b).size - beside.get(a).size;
      return by > 0 ? b : a;
    });
  let c = 0;
  while (near(next).has(c)) c += 1;
  colour.set(next, c);
}
const busiest = [...wanted].sort(([, a], [, b]) => b.size - a.size);
const collisions = [...beside.values()].reduce((sum, others) => sum + others.size, 0) / 2;

// ---------------------------------------------------------------- the answer

const longest = (lanes) => {
  const load = Array(lanes).fill(0); // longest first onto the shortest lane (LPT)
  for (const [, card] of queue) load[load.indexOf(Math.min(...load))] += size(card);
  return Math.max(...load);
};
const table = (head, align, rows) => [head, align, ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
console.log(`# 清空跨領域存取的卡

- 全部筆數：${entries.length}；這些卡處理 ${total} 筆，其餘是回呼、動態表名與公開欄位。
- 拆成兩半：第 1 波 ${producers.size} 張提供者卡與欄位檔，第 2 波 ${queue.length} 張讀取卡，同一波不會寫同一個檔。
- 不拆半：${whole.size} 張、${collisions} 對互撞，要 ${new Set(colour.values()).size} 波；下界 ${busiest[0]?.[1].size ?? 0}（\`${busiest[0]?.[0] ?? "無"}\`）。
- 只動欄位的讀取卡：${queue.filter(([, card]) => !(card.star || card.write || card.import)).length} 張。

${table(
  ["第 2 波條數", 2, 4, 6, 8],
  ["---", "---:", "---:", "---:", "---:"],
  [["最長那條的筆數", ...[2, 4, 6, 8].map(longest)]],
)}

## 第 1 波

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

## 第 2 波

${table(
  ["卡", "唯一檔案", "筆數", "欄位", "`.*`", "寫", "匯入", "要先有"],
  ["---", "---", "---:", "---:", "---:", "---:", "---:", "---"],
  queue.map(([file, card], index) => [
    `R${index + 1}`,
    `\`${file}\``,
    size(card),
    card.column,
    card.star,
    card.write,
    card.import,
    [...card.needs].map((need) => nameOf.get(need) ?? need).join("、") || "無",
  ]),
)}`);
