// Which provider cards can start: node first-wave.mjs <moved tree> <cards.md>
// Each symbol of a card, with what it pulls along, is written into the homes the boundary rule allows for its users, all
// in one copy of the source, and scanned once. An entry the copy adds is `moved` (the provider's file holds the same
// one now) or `new` (the symbol cannot live there as it is). Then the reads of a higher domain, which a column file
// cannot publish: the lower file may not import it.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [tree, cardsFile] = process.argv.slice(2).map((path) => resolve(path));
const ts = createRequire(join(tree, "package.json"))("typescript");
const { scan, openSchema } = await import(pathToFileURL(join(tree, "scripts/storage-boundaries/scan.mjs")).href);

const ORDER = ["base", "work-record", "knowledge", "follow-up", "reporting", "insight", "app", "platform", "assembly"];
const PEERS = new Set(["app", "platform"]);
const rank = (category) => (PEERS.has(category) ? ORDER.indexOf("app") : ORDER.indexOf(category));
const categoryOf = (file) => (file.includes("/") ? file.split("/")[0] : "assembly");
const legal = (from, to) => {
  const [a, b] = [categoryOf(from), categoryOf(to)];
  return a === b || a === "assembly" || (rank(b) < rank(a) && (b === "base" || /\/(queries|commands)\//.test(to)));
};

const cards = readFileSync(cardsFile, "utf8");
const providers = [...cards.matchAll(/^\| (S\d+) \| `([^`]+)`＋新家 \| ([^|]+) \|/gm)].map(([, id, file, names]) => ({
  id,
  file,
  names: names.trim().split(" "),
}));
const readers = new Map(
  [...cards.matchAll(/^\| (R\d+) \| `([^`]+)` \|/gm)].map(([, id, file]) => [posix.basename(file), id]),
);

const root = mkdtempSync(join(tmpdir(), "first-wave-"));
const source = join(root, "src");
try {
  cpSync(join(tree, "packages/storage/src"), source, { recursive: true });
  const files = readdirSync(source, { recursive: true }).filter((file) => file.endsWith(".ts"));
  const parsed = new Map(
    files.map((file) => [file, ts.createSourceFile(file, readFileSync(join(source, file), "utf8"), 99, true)]),
  );
  const users = new Map();
  for (const [file, { statements }] of parsed)
    for (const node of statements) {
      if (!ts.isImportDeclaration(node) || !node.moduleSpecifier.text.startsWith(".")) continue;
      const target = posix.join(posix.dirname(file), node.moduleSpecifier.text).replace(/\.js$/, ".ts");
      if (legal(file, target)) continue;
      for (const element of node.importClause?.namedBindings?.elements ?? []) {
        const key = `${target}#${(element.propertyName ?? element.name).text}`;
        users.set(key, [...(users.get(key) ?? []), file]);
      }
    }

  const schema = await openSchema();
  const now = scan(source, schema);
  const trials = [];
  const handedOn = [];
  for (const { id, file, names: taken } of providers) {
    const { statements } = parsed.get(file);
    const declared = new Map();
    const imported = new Map();
    for (const node of statements) {
      if (ts.isImportDeclaration(node))
        for (const element of node.importClause?.namedBindings?.elements ?? [])
          imported.set(element.name.text, { node, element });
      else if (ts.isExportDeclaration(node))
        for (const element of node.moduleSpecifier ? (node.exportClause?.elements ?? []) : [])
          imported.set(element.name.text, { node, element });
      else if (ts.isVariableStatement(node))
        for (const declaration of node.declarationList.declarations) declared.set(declaration.name.getText(), node);
      else if (node.name) declared.set(node.name.text, node);
    }
    const names = taken.filter((name) => declared.has(name));
    for (const name of taken.filter((name) => !declared.has(name)))
      handedOn.push(
        `| ${id} | ${name} | 搬宣告它的檔：\`${imported.get(name)?.node.moduleSpecifier.text}\` | | | 沒有量 |`,
      );
    const own = categoryOf(file);
    const groups = new Map();
    for (const name of names) {
      const by = users.get(`${file}#${name}`) ?? [];
      const lowest = by.map(categoryOf).sort((a, b) => rank(a) - rank(b))[0] ?? own;
      const node = declared.get(name);
      const type = Boolean(node && (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)));
      const homes =
        rank(lowest) > rank(own) ? [`${own}/queries`] : lowest === "base" ? ["base"] : ["base", `${lowest}/queries`];
      const key = name;
      const group = groups.get(key) ?? { type, homes, names: [], users: new Set() };
      group.names.push(name);
      for (const user of by) group.users.add(user);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const seen = new Set();
      const borrowed = new Set();
      const queue = [...group.names];
      while (queue.length > 0) {
        const name = queue.pop();
        if (seen.has(name)) continue;
        seen.add(name);
        if (imported.has(name)) borrowed.add(name);
        if (!declared.has(name)) continue;
        const visit = (node) => {
          if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node))
            if (declared.has(node.text) || imported.has(node.text)) queue.push(node.text);
          ts.forEachChild(node, visit);
        };
        visit(declared.get(name));
      }
      const nodes = statements.filter((node) => [...seen].some((name) => declared.get(name) === node));
      for (const home of group.homes) {
        const name = `trial-home-${trials.length}.ts`;
        const imports = [...borrowed].map((key) => {
          const { node, element } = imported.get(key);
          const path = node.moduleSpecifier.text;
          const inside = posix.relative(home, posix.join(posix.dirname(file), path));
          const from = path.startsWith(".") ? (inside.startsWith(".") ? inside : `./${inside}`) : path;
          const typeOnly = ts.isImportDeclaration(node) && node.importClause.isTypeOnly;
          return `import ${typeOnly ? "type " : ""}{ ${element.getText()} } from "${from}";`;
        });
        mkdirSync(join(source, home), { recursive: true });
        writeFileSync(join(source, home, name), [...imports, ...nodes.map((node) => node.getText())].join("\n"));
        trials.push({ id, file, home, name, ...group, pulls: seen.size - group.names.length - borrowed.size });
      }
    }
  }

  const then = scan(source, schema);
  const lines = ["# 第一波：每個符號放進合規的新家，會多出什麼", ""];
  const least = new Map();
  for (const trial of trials) {
    const added = [...then.keys].filter((key) => key.includes(trial.name) && !now.keys.has(key));
    const without = (key, name) => key.replace(name, "");
    const held = new Set([...now.keys].map((key) => without(key, posix.basename(trial.file))));
    trial.moved = added.filter((key) => held.has(without(key, trial.name))).map((key) => key.replace(trial.name, "~"));
    trial.fresh = added.filter((key) => !held.has(without(key, trial.name))).map((key) => key.replace(trial.name, "~"));
    const key = `${trial.id} ${trial.type} ${trial.names}`;
    const best = least.get(key);
    const cost = ({ fresh, moved }) => fresh.length * 1000 + moved.length;
    if (!best || cost(trial) < cost(best)) least.set(key, trial);
  }
  lines.push(
    "| 卡 | 符號 | 最好的新家 | 最多連帶幾個名字 | 原有的換檔名 | 新的 |",
    "| --- | --- | --- | ---: | --- | --- |",
  );
  const rows = Map.groupBy(least.values(), ({ id, home, moved, fresh }) =>
    [id, home, ...moved, "|", ...fresh].join(" "),
  );
  for (const group of rows.values()) {
    const [{ id, home, moved, fresh }] = group;
    const symbols = group.map(({ type, names }) => `${names}${type ? "（型別）" : ""}`).join(" ");
    const pulls = Math.max(...group.map((trial) => trial.pulls));
    lines.push(
      `| ${id} | ${symbols} | \`${home}\` | ${pulls} | ${moved.join("；") || "無"} | ${fresh.join("；") || "無"} |`,
    );
  }
  lines.push(...handedOn);

  const reads = [...new Map(now.reads.map((read) => [read.key, read])).values()];
  const upward = reads.filter(({ reader, owner }) => rank(owner) > rank(reader));
  const byFile = Map.groupBy(upward, ({ key }) => key.split(" ")[1]);
  lines.push("", `# 低層讀高層：${upward.length} 筆（全部 ${reads.length}），欄位檔清不掉`, "");
  lines.push("| 卡 | 檔案 | 筆數 | 欄位 |", "| --- | --- | ---: | --- |");
  for (const [file, list] of [...byFile].sort((a, b) => b[1].length - a[1].length))
    lines.push(
      `| ${readers.get(file) ?? "無卡"} | \`${file}\` | ${list.length} | ${list.map(({ key }) => key.split(" ").at(-1)).join(" ")} |`,
    );
  console.log(lines.join("\n"));
} finally {
  rmSync(root, { recursive: true, force: true });
}
