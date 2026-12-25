// 過期清單（第 1 題）。node check-stale.mjs <記下的 SQL 檔>（record-sql.mjs 做的）
//   1 原型跑過的每一句 SQL，在新基準的空資料庫上 prepare：只有基準、再加上第四階段的表與欄。
//   2 素材分支裡沒有代入的 SQL 字面，同樣逐句 prepare；有代入的（${}）只計數，不當成查過。
//   3 兩個基準之間，資料庫物件與具名的函式、型別少了什麼；素材、任務書有沒有提到。
import { URL } from "node:url";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "./lab.mjs";
import { install } from "./rules.mjs";

const [OLD, NEW] = ["44a4c76b6e56c7cff0b4747dd83d446219821fb8", "fa06c42e581a0d450e2b005762accfffce2521d6"];
const MATERIALS = [
  "p40-whole",
  "p40-version-vector",
  "p40-version-trigger",
  "p40-import-rule",
  "p40-import-flag",
  "p40-import-answer",
  "p40-reconfirm",
  "p40-deletion-rows",
  "p40-request-rows",
  "p40-retention",
];
const root = new URL("../../..", import.meta.url).pathname;
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
const grep = (...args) => {
  try {
    return git("grep", ...args)
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
};

const base = new DatabaseSync(":memory:");
const store = new WorkIntelligenceStore(":memory:");
{
  // 沒有 request-rows 的那一份：就是這個儲存庫建置好的產品。
  const { WorkIntelligenceStore: Base } = await import(
    new URL("../../../packages/storage/dist/index.js", import.meta.url).href
  );
  const plain = new Base(":memory:");
  for (const { sql } of plain.db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND type <> 'trigger' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_fts_%' ORDER BY type = 'index'",
    )
    .all())
    base.exec(sql);
  plain.close();
}
install(store.db);
const why = (db, sql) => {
  try {
    db.prepare(sql);
    return undefined;
  } catch (error) {
    return error.message;
  }
};
const sameKind = (rows) => {
  const by = Map.groupBy(rows, ([, error]) => error);
  return [...by].map(
    ([error, list]) => `${error}（${list.length} 句：${[...new Set(list.map(([at]) => at))].slice(0, 6).join("、")}）`,
  );
};

const recorded = process.argv[2]
  ? [
      ...new Map(
        readFileSync(process.argv[2], "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .map((each) => [each.sql, each]),
      ).values(),
    ]
  : [];
// 一次送幾句的（加欄、交易）只能執行，不能 prepare；install 已經整段執行過。
const single = recorded.filter(({ call }) => call === "prepare");
const onBase = single.map(({ at, sql }) => [at, why(base, sql)]).filter(([, error]) => error);
const onWhole = single.map(({ at, sql }) => [at, why(store.db, sql)]).filter(([, error]) => error);
console.log(
  `1 原型跑過 ${recorded.length} 句（prepare ${single.length}、exec ${recorded.length - single.length}）；只有基準時 ${onBase.length} 句不能 prepare，加上第四階段的表與欄後 ${onWhole.length} 句`,
);
for (const line of sameKind(onBase)) console.log(`    只有基準：${line}`);
for (const line of sameKind(onWhole)) console.log(`    過期：${line}`);

console.log("2 素材的 SQL 字面");
for (const name of MATERIALS) {
  const files = git("ls-tree", "-r", "--name-only", `origin/claude/${name}`, `docs/experiments/${name}`)
    .split("\n")
    .filter((file) => file.endsWith(".mjs"));
  const failed = [];
  let [plain, filled] = [0, 0];
  for (const file of files) {
    const text = git("show", `origin/claude/${name}:${file}`);
    for (const [, , sql] of text.matchAll(/(["`])((?:SELECT|WITH|INSERT|UPDATE|DELETE)\b(?:(?!\1)[^\\]|\\.)*)\1/g)) {
      if (sql.includes("${")) {
        filled += 1;
        continue;
      }
      plain += 1;
      const error = why(store.db, sql.replaceAll("\\n", "\n").replaceAll('\\"', '"'));
      if (error) failed.push([file.split("/").at(-1), error]);
    }
  }
  console.log(`  ${name}：${plain} 句，不能 prepare ${failed.length}；有代入、沒有逐句查 ${filled}`);
  for (const line of sameKind(failed)) console.log(`      ${line}`);
}

const NAMED =
  "^(export )?(async )?(function|class|const|interface|type) [A-Za-z_0-9]+|^  (public|private) (readonly |async |static )*[A-Za-z_0-9]+\\(";
const names = (commit) =>
  new Set(
    grep("-hE", NAMED, commit, "--", ":(glob)packages/*/src/**", ":(glob)apps/*/src/**").map(
      (line) => /(?:function|class|const|interface|type) (\w+)/.exec(line)?.[1] ?? /(\w+)\(/.exec(line)?.[1],
    ),
  );
const [before, after] = [names(OLD), names(NEW)];
// 資料庫物件：舊基準的 migration 與結構檔裡 CREATE 過的名稱，新基準的空資料庫已經沒有的。
const created = new Set(
  grep("-hoE", "(TABLE|INDEX|TRIGGER)( IF NOT EXISTS)? [a-z_0-9]+", OLD, "--", "packages/storage/src").map((line) =>
    line.split(" ").at(-1),
  ),
);
const objects = new Set(
  base
    .prepare("SELECT name FROM sqlite_master")
    .all()
    .map(({ name }) => name),
);
const still = new Set([
  ...objects,
  ...store.db
    .prepare("SELECT name FROM sqlite_master")
    .all()
    .map(({ name }) => name),
]);
const gone = [
  ...[...before].filter((name) => !after.has(name)),
  ...[...created].filter((name) => name.length > 6 && !still.has(name)),
];
console.log(
  `3 具名的函式與型別少 ${[...before].filter((name) => !after.has(name)).length} 個；加上資料庫物件，素材或任務書提到的：`,
);
const brief = git("show", "origin/claude/exit-gate-scripts:tools/gate-cloud/brief-p4-whole.md");
for (const name of gone) {
  const found = MATERIALS.flatMap((each) =>
    grep("-nwF", name, `origin/claude/${each}`, "--", `docs/experiments/${each}`).map((line) =>
      line.split(`docs/experiments/`)[1].split(":").slice(0, 2).join(":"),
    ),
  );
  if (new RegExp(`\\b${name}\\b`).test(brief)) found.push("原任務書");
  if (found.length > 0) console.log(`  ${name}：${found.join("、")}`);
}
process.exitCode = onWhole.length > 0 ? 1 : 0;
