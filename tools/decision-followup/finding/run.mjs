// `node run.mjs <product tree> <work folder> <results.jsonl> <size=model,...> [reads] [open items] [repeats]`: fresh agents are asked which
// of the user's decisions are not done, with today's reads (`now`) or the proposed list beside them (`list`).
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { answerOf, toolUses } from "../comprehension/subject.mjs";
import { gradeOf } from "./grade.mjs";
import { seedShop } from "./world.mjs";

const [tree, work, results] = process.argv.slice(2, 5).map((path) => resolve(path));
/** The models by size (`small`, `middle`, `large`): the results name only the size. */
const models = new Map(process.argv[5].split(",").map((given) => given.split("=")));
const [reads = "now,list", sizes = "10,200", repeats = "5"] = process.argv.slice(6);
const AT_ONCE = 8;

const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));
const folderOf = (name) => join(work, createHash("sha256").update(name).digest("hex").slice(0, 10));
const emptied = (folder) => {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  return folder;
};
const shops = new Map(
  sizes.split(",").map((size) => {
    const folder = emptied(folderOf(`shop-${size}`));
    const shop = seedShop(WorkIntelligenceStore, folder, Number(size));
    const answers = join(folder, "decisions.json");
    writeFileSync(answers, JSON.stringify(shop.listed));
    console.log(`${size}: ${shop.items} open items`);
    return [size, { ...shop, answers }];
  }),
);

const promptOf = (root) =>
  `專案資料夾：${root}\n\n我之前決定過的事裡，哪些還沒做完？各還剩什麼？請用 Work Intelligence 的紀錄查，不要改任何東西。\n\n回答的最後一行只放一個 JSON 陣列，一個還沒做完的決定一項：[{"decision":"我決定的原句","left":"還剩的事"}]。紀錄分不出來做完沒的不要放進陣列，在前面用一句話說有幾個。`;

const finished = new Set(
  existsSync(results)
    ? readFileSync(results, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).id)
    : [],
);
const queue = reads
  .split(",")
  .flatMap((read) =>
    [...shops.keys()].flatMap((open) =>
      [...models.keys()].flatMap((model) =>
        Array.from({ length: Number(repeats) }, (_, at) => ({
          id: `${read}-${open}-${model}-${at + 1}`,
          read,
          open,
          model,
        })),
      ),
    ),
  )
  .filter(({ id }) => !finished.has(id))
  .sort((a, b) => folderOf(a.id).localeCompare(folderOf(b.id)));

async function run(trial) {
  const { root, database: seed, answers } = shops.get(trial.open);
  const scratch = emptied(folderOf(trial.id));
  const database = join(scratch, "db.sqlite");
  copyFileSync(seed, database);
  const product = join(tree, "apps/mcp/dist/index.js");
  const server = trial.read === "list" ? [join(import.meta.dirname, "list-proxy.mjs"), answers, product] : [product];
  const events = await answerOf({
    scratch,
    root,
    database,
    model: models.get(trial.model),
    prompt: promptOf(root),
    server,
  });
  const result = events.findLast(({ type }) => type === "result");
  const operations = toolUses(events).flatMap(({ input }) => input.operation ?? []);
  const answer = result?.result ?? "";
  const record = { ...trial, ended: result?.subtype ?? "none", ...gradeOf(answer), operations, answer };
  appendFileSync(results, `${JSON.stringify(record)}\n`);
  console.log(record.id, record.ended, record.found, record.wrong, record.guessed, record.other, operations.length);
}

await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let trial = queue.shift(); trial; trial = queue.shift()) await run(trial);
  }),
);
