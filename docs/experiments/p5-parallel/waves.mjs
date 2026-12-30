// waves.mjs <moved tree> <cards.md> <first-wave.md> [<a.ts>+<b.ts> …]: which cards can be done at the same time, as
// Markdown. With pairs of files: whether the cards of the two can, and why not.
//
// Here a card is whole: one that moves symbols also changes everyone who imports them, and no re-export is left behind.
// Two cards can be done together when they write no file in common and neither waits for the other, directly or through
// others. A card writes the files of its symbols, their users, the tests that import one of those, and every list that
// names what it changes; a symbol that moves takes along what it uses of its file, and the users of that change too. A card
// whose files cannot be told before somebody designs it is done alone.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [root, cardsFile, trialsFile] = process.argv.slice(2, 5).map((path) => resolve(path));
const asked = process.argv.slice(5).map((pair) => pair.split("+"));
const ts = createRequire(join(root, "package.json"))("typescript");
const { openSchema, scanRepository } = await import(
  pathToFileURL(join(root, "scripts/storage-boundaries/scan.mjs")).href
);

/** Seconds, from report.md section 5: a use took 12 to rewrite, a card 290 to check, a wave 300. */
const TIME = { use: 12, card: 290, wave: 300 };
const add = (map, key, value) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(value);
const rows = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .map((line) =>
      line
        .slice(2, -2)
        .split(" | ")
        .map((cell) => cell.trim()),
    );

// ---------------------------------------------------------------- the source and what stands outside it
const IN = "packages/storage/src/";
const source = join(root, "packages/storage/src");
const files = readdirSync(source, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .map((file) => file.replaceAll("\\", "/"));
const byName = new Map(files.map((file) => [basename(file), file]));
const importers = new Map(); // file#symbol -> files
const imported = new Map(); // file -> [file#symbol]
const declared = new Map(); // file -> symbol -> { text, isExported, isClass }
const nodes = new Map(); // file -> name -> its declaration, a type's too
for (const file of files) {
  const { statements } = ts.createSourceFile(file, readFileSync(join(source, file), "utf8"), 99, true);
  declared.set(file, new Map());
  nodes.set(file, new Map());
  for (const node of statements)
    for (const { name } of ts.isVariableStatement(node) ? node.declarationList.declarations : [node])
      if (name && !ts.isImportDeclaration(node)) nodes.get(file).set(name.getText(), node);
  for (const node of statements) {
    const isClass = ts.isClassDeclaration(node);
    if (!isClass && !ts.isVariableStatement(node) && !ts.isFunctionDeclaration(node)) continue;
    const isExported = Boolean(node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword));
    for (const { name } of ts.isVariableStatement(node) ? node.declarationList.declarations : [node])
      declared.get(file).set(name.getText(), { text: node.getText(), isExported, isClass });
  }
  for (const node of statements) {
    const from = node.moduleSpecifier?.text;
    if (!from?.startsWith(".")) continue;
    const target = posix.join(posix.dirname(file), from).replace(/\.js$/, ".ts");
    const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
    for (const { propertyName, name } of names?.elements ?? []) {
      add(importers, `${target}#${(propertyName ?? name).text}`, file);
      add(imported, file, `${target}#${(propertyName ?? name).text}`);
    }
  }
}
/** What a file exports that holds one of the words, itself or through a name of the same file: these change with it. */
function changedBy(file, words) {
  const own = declared.get(file);
  const has = (text, names) => names.length > 0 && new RegExp(`\\b(${names.join("|")})\\b`).test(text);
  const found = new Set([...own].filter(([, { text }]) => has(text, words)).map(([name]) => name));
  for (let size = -1; size < found.size;) {
    size = found.size;
    for (const [name, { text }] of own) if (has(text, [...found])) found.add(name);
  }
  return [...found].filter((name) => own.get(name).isExported);
}
/** A symbol and all of its file that it uses, itself or through another of them. */
function takenAlong(file, symbol) {
  const taken = new Set([symbol]);
  const visit = (node) => {
    const isMember = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
    if (ts.isIdentifier(node) && !isMember && nodes.get(file).has(node.text)) taken.add(node.text);
    ts.forEachChild(node, visit);
  };
  for (const name of taken) if (nodes.get(file).has(name)) visit(nodes.get(file).get(name));
  return [...taken];
}
const outside = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 })
  .split("\0")
  .filter((path) => /\.(ts|mjs|js|json)$/.test(path) && !path.startsWith(IN) && !path.startsWith("docs/"))
  .map((path) => [path, readFileSync(join(root, path), "utf8")])
  .filter(([, text]) => /\.(js|ts)\b/.test(text));
const naming = new Map();
const outsideNaming = (file) => {
  const name = basename(file, ".ts").replaceAll(".", "\\.");
  if (!naming.has(file))
    naming.set(
      file,
      outside.filter(([, text]) => new RegExp(`/${name}\\.(js|ts)\\b`).test(text)),
    );
  return naming.get(file);
};
/**
 * The tests that load a file, and with symbols of it the lists that name one of them too. Hundreds of tests load the
 * assembly for its service: what it imports is no concern of theirs.
 */
const besides = (file, symbols = []) =>
  outsideNaming(file)
    .filter(([path, text]) => {
      const loads =
        file.includes("/") &&
        path.startsWith("tests/") &&
        new RegExp(`(from|import\\()\\s*"[^"]*/${basename(file, ".ts")}\\.js"`).test(text);
      return loads || symbols.some((symbol) => new RegExp(`\\b${symbol}\\b`).test(text));
    })
    .map(([path]) => path);

// ---------------------------------------------------------------- the cards
const cards = new Map(); // id -> { files, waits, uses, alone }
const card = (id, first = {}) =>
  cards.get(id) ?? cards.set(id, { files: new Set(), waits: new Set(), uses: 0, alone: undefined, ...first }).get(id);
const schema = await openSchema();
const { keys, places, reads } = scanRepository(root, undefined, schema);
const ownerOf = new Map(reads.map(({ key, owner }) => [key, owner]));
const indexes = Map.groupBy(
  schema.db.prepare("SELECT name, tbl_name AS made FROM sqlite_schema WHERE type = 'index'").all(),
  ({ made }) => made,
);
schema.close();
/**
 * All that is written when symbols of a file change. The assembly makes every service and names nothing inside one. The
 * lists name where a call of SQLite is and the shape of its SQL: a symbol that moves changes them, a rewritten use does not.
 */
const write = (one, file, symbols, isMoved = false) => {
  const users = symbols.flatMap((symbol) => {
    const all = [...(importers.get(`${file}#${symbol}`) ?? [])];
    return declared.get(file).get(symbol)?.isClass ? all.filter((user) => user.includes("/")) : all;
  });
  for (const user of [file, ...users]) {
    one.files.add(user);
    for (const path of besides(user, isMoved && user === file ? symbols : [])) one.files.add(path);
  }
};
const cleaning = new Map(); // file -> the cards that clear its uses
const rank = (file) =>
  ["base", "work-record", "knowledge", "follow-up", "reporting", "insight"].indexOf(places.get(file).value);

const stuck = new Set(); // a symbol that no legal home takes as it is
const homes = new Map();
for (const [id, names, home, , , fresh] of rows(trialsFile).filter(([id]) => /^S\d+$/.test(id)))
  for (const name of names.replaceAll("（型別）", "").split(" ")) {
    homes.set(`${id} ${name}`, home.replaceAll("`", ""));
    if (fresh !== "無") stuck.add(`${id} ${name}`);
  }
const cardOf = new Map(); // file#symbol -> card
for (const [id, cell, , names] of rows(cardsFile).filter(([id]) => /^S\d+$/.test(id))) {
  const file = /`([^`]+)`/.exec(cell)[1];
  for (const symbol of names.split(" ")) {
    const isStuck = stuck.has(`${id} ${symbol}`);
    const one = card(isStuck ? `${id}?` : id, { alone: isStuck ? "搬到哪裡都多出新的違規，要先試做" : undefined });
    cardOf.set(`${file}#${symbol}`, one);
    write(one, file, takenAlong(file, symbol), true);
    if (!isStuck) one.files.add(`${homes.get(`${id} ${symbol}`)}/${basename(file, ".ts")}（新）`);
  }
}
for (const key of keys) {
  const [kind, name, third, fourth] = key.split(" ");
  const reader = byName.get(name);
  if (kind === "import") {
    const target = byName.get(fourth);
    const moved = [...cardOf].filter(
      ([symbol]) => symbol.startsWith(`${target}#`) && importers.get(symbol)?.has(reader),
    );
    for (const one of new Set(moved.map(([, one]) => one))) {
      one.uses += 1;
      add(cleaning, name, one);
    }
    if (moved.length > 0) continue;
    const one = card(name);
    one.alone = "匯入一個類別，要先設計它需要的那一部分";
    one.files.add(reader);
    one.uses += 1;
    add(cleaning, name, one);
  } else if (kind === "sql") {
    const one = card(name);
    one.uses += 1;
    add(cleaning, name, one);
    const [table, column] = fourth.split(".");
    write(
      one,
      reader,
      changedBy(reader, [table, column, ...(indexes.get(table) ?? []).map((index) => index.name)].filter(Boolean)),
    );
    const owner = ownerOf.get(key);
    if (third === "write") one.alone = "寫別的領域的表，要先設計由誰寫";
    else if (rank(reader) >= 0 && rank(reader) < rank([...places].find(([, { value }]) => value === owner)[0]))
      one.alone ??= "低層讀高層，欄位檔清不掉，要先決定歸誰";
    else {
      card(`欄位 ${owner}`).files.add(`${owner}/queries/columns.ts（新）`);
      one.waits.add(`欄位 ${owner}`);
    }
  }
}
// What a card moves may import what another card moves: that one goes first.
const idOf = new Map([...cards].map(([id, one]) => [one, id]));
for (const [symbol, one] of cardOf)
  for (const other of imported.get(symbol.split("#")[0]) ?? [])
    if (cardOf.has(other) && cardOf.get(other) !== one && !cardOf.get(other).waits.has(idOf.get(one)))
      one.waits.add(idOf.get(cardOf.get(other)));

// ---------------------------------------------------------------- together or not
const ids = [...cards.keys()];
const before = new Map(ids.map((id) => [id, new Set()])); // through others too
for (const id of ids) {
  const queue = [...cards.get(id).waits];
  while (queue.length > 0) {
    const next = queue.pop();
    if (before.get(id).has(next)) continue;
    before.get(id).add(next);
    queue.push(...cards.get(next).waits);
  }
}
const common = (a, b) => [...cards.get(a).files].filter((file) => cards.get(b).files.has(file));
const apart = new Map(ids.map((id) => [id, new Map()]));
for (const [i, a] of ids.entries())
  for (const b of ids.slice(i + 1)) {
    const alone = [a, b].filter((id) => cards.get(id).alone);
    const shared = common(a, b);
    let why;
    if (alone.length > 0) why = `${alone.join("、")} 判斷不出來`;
    else if (before.get(a).has(b) || before.get(b).has(a)) why = "有先後";
    else if (shared.length > 0)
      why = `都寫 ${shared.slice(0, 3).join("、")}${shared.length > 3 ? ` 等 ${shared.length} 檔` : ""}`;
    if (why) (apart.get(a).set(b, why), apart.get(b).set(a, why));
  }
if (asked.length > 0) {
  for (const pair of asked) {
    // A file with nothing left to clear is asked as if all it exports changed.
    const [left, right] = pair.map((name) => {
      if (cleaning.has(name)) return [...cleaning.get(name)].map((one) => idOf.get(one));
      const one = { files: new Set(), waits: new Set() };
      write(
        one,
        byName.get(name),
        [...declared.get(byName.get(name))].filter(([, { isExported }]) => isExported).map(([symbol]) => symbol),
      );
      cards.set(`（${name}）`, one);
      return [`（${name}）`];
    });
    const why = left.flatMap((a) =>
      right.flatMap((b) => {
        if (a === b) return `同一張卡 ${a}`;
        const shared = common(a, b);
        const reason =
          apart.get(a)?.get(b) ??
          (!(apart.has(a) && apart.has(b)) && shared.length > 0 && `都寫 ${shared.slice(0, 3).join("、")}`);
        return reason ? `${a}×${b}：${reason}` : [];
      }),
    );
    const first = [...left, ...right].flatMap((id) => [...cards.get(id).waits].map((other) => `${id} 等 ${other}`));
    console.log(
      `${pair.join(" × ")}：${why.length > 0 ? "不能同時" : "可以同時"}\n  ${[...why, ...first].join("\n  ")}`,
    );
  }
  process.exit();
}
const seconds = (id) => cards.get(id).uses * TIME.use + TIME.card;
/** The heaviest set of cards that can all be done together; exact, by trying each card in or out. */
function together(list, weight) {
  let best = [];
  let most = 0;
  const go = (rest, taken, sum) => {
    if (sum > most) [best, most] = [taken, sum];
    if (sum + rest.reduce((total, id) => total + weight(id), 0) <= most) return;
    const [first, ...others] = rest;
    go(
      others.filter((id) => !apart.get(first).has(id)),
      [...taken, first],
      sum + weight(first),
    );
    go(others, taken, sum);
  };
  go(
    [...list].sort((a, b) => apart.get(b).size - apart.get(a).size),
    [],
    0,
  );
  return best;
}
const tail = new Map(); // the longest chain of waiting that begins with a card
const tailOf = (id) => {
  if (!tail.has(id))
    tail.set(id, seconds(id) + Math.max(0, ...ids.filter((other) => cards.get(other).waits.has(id)).map(tailOf)));
  return tail.get(id);
};
const waves = [];
const done = new Set();
while (done.size < ids.length) {
  const ready = ids.filter((id) => !done.has(id) && [...before.get(id)].every((other) => done.has(other)));
  // Cards that block many of those left go first.
  const wave = together(ready, (id) => 1 + [...apart.get(id).keys()].filter((other) => !done.has(other)).length);
  waves.push(wave);
  for (const id of wave) done.add(id);
}

// ---------------------------------------------------------------- the answer
const minutes = (sum) => `${Math.round(sum / 60)} 分`;
const chain = ids.reduce((a, b) => (tailOf(b) > tailOf(a) ? b : a));
const path = [chain];
for (
  let next;
  (next = ids.filter((id) => cards.get(id).waits.has(path.at(-1))).sort((a, b) => tailOf(b) - tailOf(a))[0]);
)
  path.push(next);
const alone = ids.filter((id) => cards.get(id).alone);
const pairs = [...apart.values()].reduce((sum, others) => sum + others.size, 0) / 2;
const most = together(ids, () => 1);
const queued = ids.reduce((sum, id) => sum + seconds(id), 0);
/**
 * All waves one after the other, each spread over so many lanes, the longest card first onto the shortest lane. What
 * several did apart is checked together after their wave, and all of it at the end.
 */
const spread = (lanes) =>
  waves.reduce((sum, wave) => {
    const load = Array(lanes).fill(0);
    for (const one of wave.map(seconds).sort((a, b) => b - a)) load[load.indexOf(Math.min(...load))] += one;
    return sum + Math.max(...load) + (wave.length > 1 ? TIME.wave : 0);
  }, TIME.wave);
const table = (head, body) => [head, head.map(() => "---"), ...body].map((row) => `| ${row.join(" | ")} |`).join("\n");
const wanted = new Map();
for (const [id, { files: written, alone: by }] of cards) if (!by) for (const file of written) add(wanted, file, id);
console.log(`# 哪些卡能同時做

- ${ids.length} 張卡，其中 ${alone.length} 張判斷不出來，各自單獨做。${(ids.length * (ids.length - 1)) / 2} 對裡有 ${pairs} 對不能同時。
- 最多同時 ${most.length} 張：${most.join("、")}。
- ${waves.length} 波。波數由貪心法排出，不保證最少。
- 全部排隊要 ${minutes(queued + TIME.wave)}。
- 先後最長的一條：${path.join(" → ")}，${minutes(tailOf(chain))}。但判斷不出來的卡也要一張接一張，那段就要 ${minutes(alone.reduce((sum, id) => sum + seconds(id), 0))}。

時間只算改寫（每筆 ${TIME.use} 秒）與每張卡的檢查（${TIME.card} 秒），不含設計、試做與審查。兩張以上的波末尾合起來檢查一次，全部做完再一次，每次 ${TIME.wave} 秒。

${table(
  ["同時幾條", "2", "4", "8", "不限"],
  [["做完要多久", ...[2, 4, 8, ids.length].map((lanes) => minutes(spread(lanes)))]],
)}

## 每一波

${table(
  ["波", "張數", "卡"],
  waves.map((wave, i) => [i + 1, wave.length, wave.join("、")]),
)}

## 每張卡

${table(
  ["卡", "筆數", "寫幾個檔", "要等", "單獨做的原因"],
  ids.map((id) => {
    const { uses, files: written, waits, alone: why } = cards.get(id);
    return [id, uses, written.size, [...waits].join("、") || "無", why ?? ""];
  }),
)}

## 最多卡要寫的檔

${table(
  ["檔案", "卡"],
  [...wanted]
    .filter(([, by]) => by.size > 1)
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 15)
    .map(([file, by]) => [`\`${file}\``, [...by].join("、")]),
)}

## 不能同時的每一對（不含判斷不出來的卡）

${table(
  ["甲", "乙", "原因"],
  ids.flatMap((a, i) =>
    [...apart.get(a)]
      .filter(([b]) => ids.indexOf(b) > i && !cards.get(a).alone && !cards.get(b).alone)
      .map(([b, why]) => [a, b, why]),
  ),
)}`);
