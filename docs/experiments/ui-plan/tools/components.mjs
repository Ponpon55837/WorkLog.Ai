/* global URL */
// Usage: node components.mjs <folder with the baseline's apps/web and tests> > components.md
// Joins decisions.tsv with what the source says: the pages that reach each component and the tests that touch it.
// Exits 1 when a component has no decision or a decision names no component.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.argv[2];
const src = path.join(root, "apps/web/src");
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
  );
const files = walk(src).filter((file) => /\.(vue|ts)$/.test(file));
const text = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
const vue = files.filter((file) => file.endsWith(".vue"));
const known = new Set(files);

function importsOf(file) {
  return [...text.get(file).matchAll(/(?:from\s+|import\()\s*"(\.[^"]+)"/g)]
    .map((match) => path.normalize(path.join(path.dirname(file), match[1])))
    .filter((target) => known.has(target) && target.endsWith(".vue") && !target.includes("/views/"));
}
const pages = new Map(vue.map((file) => [file, new Set()]));
for (const page of vue.filter((file) => file.includes("/views/") || /App(Overlays)?\.vue$/.test(file))) {
  const seen = new Set([page]);
  for (const file of seen) for (const target of importsOf(file)) seen.add(target);
  for (const file of seen) pages.get(file).add(path.basename(page, ".vue").replace(/View$/, ""));
}

const tests = ["tests/web", "tests/e2e"]
  .flatMap((dir) => walk(path.join(root, dir)))
  .filter((file) => file.endsWith(".ts"))
  .map((file) => ({
    file,
    name: path.basename(file).replace(/\.(test|spec)\.ts$/, ""),
    body: readFileSync(file, "utf8"),
  }));
const e2e = tests.filter((test) => test.file.includes("/e2e/") && test.file.endsWith(".spec.ts"));
const unit = tests.filter((test) => test.file.includes("/tests/web/"));

/** A spec touches a component when it names one of its test ids, its classes or a text only domain copy uses. */
function specsOf(source) {
  const ids = [...source.matchAll(/data-testid="([^"]+)"/g)].map((match) => match[1]);
  const classes = [...source.matchAll(/class="([a-z][^"]*)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter((name) => name.length > 5);
  const keys = [...source.matchAll(/\bt\(\s*"([\w.]+)"/g)]
    .map((match) => match[1])
    .filter((key) => !key.startsWith("common."));
  return e2e.filter(
    ({ body }) =>
      ids.some((id) => body.includes(`"${id}"`) || body.includes(`="${id}"`)) ||
      classes.some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(body)) ||
      keys.some((key) => body.includes(`"${key}"`)),
  );
}

const decisions = new Map(
  readFileSync(new URL("decisions.tsv", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split("\t"))
    .map(([file, ...rest]) => [file, rest]),
);
const names = vue.map((file) => path.relative(src, file));
const missing = names.filter((name) => !decisions.has(name));
const unknown = [...decisions.keys()].filter((name) => !names.includes(name));
const count = (word) => names.filter((name) => decisions.get(name)?.[0].startsWith(word)).length;

console.log("<!-- 由 tools/components.mjs 產生，決定寫在 tools/decisions.tsv -->\n");
console.log("# 元件對照表\n");
console.log(
  `${names.length} 個 \`.vue\`：留 ${count("留")}、改 ${count("改")}、合併 ${count("合併")}、刪 ${count("刪")}。「提交」是 commits.md 的編號，「－」表示只跟著變數換色。\n`,
);
console.log("頁面由 import 關係算出。e2e 由測試裡出現的 test id、class 或文案鍵推得，少數靠文字定位的測試可能漏列。\n");
console.log(
  "| 元件 | 行數 | 決定 | 提交 | 理由 | 頁面 | e2e | 單元測試 |\n| --- | ---: | --- | --- | --- | --- | --- | --- |",
);
for (const file of vue) {
  const name = path.relative(src, file);
  const source = text.get(file);
  const [decision = "？", commit = "", reason = ""] = decisions.get(name) ?? [];
  const list = (items) => items.join("、") || "－";
  const units = unit.filter(({ body }) => body.includes(`/${path.basename(file)}"`)).map((test) => test.name);
  console.log(
    `| \`${name.replace("components/", "")}\` | ${source.split("\n").length - 1} | ${decision} | ${commit} | ${reason} | ${list([...pages.get(file)])} | ${list(specsOf(source).map((test) => test.name))} | ${list(units)} |`,
  );
}
if (missing.length || unknown.length) {
  console.error({ missing, unknown });
  process.exitCode = 1;
}
