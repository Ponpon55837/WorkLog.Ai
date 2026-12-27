import console from "node:console";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { connectProduct, openStore } from "./product.mjs";
import { QUESTIONS } from "./questions.mjs";
import { contractFor } from "./wordings.mjs";
import { PROJECTS, projectRootOf } from "./world.mjs";

/*
 * node plan.mjs <world folder> <wording...>: adds five rounds of the wordings to plan.json and writes each run's folder.
 * A round holds every model, question and wording once in a shuffled order, so a wording that is stopped after any
 * round was still tried evenly.
 */

const ROUNDS = 5;
const TIERS = ["small", "medium", "large"];
const CONTRACTS = ["work_list_sessions", "work_search_knowledge", "work_get_session", "work_get_knowledge_history"];

/** mulberry32: the same seed gives the same order on every machine. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Fisher-Yates. */
function shuffled(items, random) {
  const order = [...items];
  for (let last = order.length - 1; last > 0; last -= 1) {
    const other = Math.floor(random() * (last + 1));
    [order[last], order[other]] = [order[other], order[last]];
  }
  return order;
}

const roundOf = (round, wordings) =>
  wordings.flatMap((wording) =>
    TIERS.flatMap((tier) => Object.keys(QUESTIONS).map((question) => ({ round, tier, question, wording }))),
  );

const clientSource = (worldRoot, run) => `#!/usr/bin/env node
const [operation, argumentsText] = process.argv.slice(2);
const socket = require("node:net").connect(${JSON.stringify(join(worldRoot, "service.sock"))});
socket.end(JSON.stringify({ run: ${JSON.stringify(run)}, operation, argumentsText }));
socket.pipe(process.stdout);
`;

const taskSource = (folder, question, projectRoot, contracts) => `# 工具

這台機器上有一套本機的工作紀錄系統，用這個指令讀它：

\`\`\`
${folder}/work <operation> '<arguments JSON>'
\`\`\`

一次執行一個指令，輸出直接自己讀；不要接管線、寫迴圈或寫腳本處理輸出。可以用的 operation 與說明：

${contracts.join("\n\n")}

# 工作

專案是「${PROJECTS[question.project].name}」，projectRoot 是 \`${projectRoot}\`。

${question.ask}
`;

const [worldRoot, ...wordings] = process.argv.slice(2);
if (!worldRoot || wordings.length === 0) throw new Error("Usage: node plan.mjs <world folder> <wording...>");
const planPath = join(worldRoot, "plan.json");
const planned = existsSync(planPath) ? JSON.parse(readFileSync(planPath, "utf8")).runs : [];
const random = randomFrom(659 + planned.length);
const added = Array.from({ length: ROUNDS }, (_, index) => shuffled(roundOf(index + 1, wordings), random))
  .flat()
  .map((run) => ({
    id: Math.floor(random() * 36 ** 6)
      .toString(36)
      .padStart(6, "0"),
    ...run,
  }));

const store = openStore(":memory:");
const product = await connectProduct(store);
const contracts = await Promise.all(CONTRACTS.map((operation) => product.contract(operation)));
for (const { id, question, wording } of added) {
  const folder = join(worldRoot, "runs", id);
  const task = QUESTIONS[question];
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "work"), clientSource(worldRoot, id), { mode: 0o755 });
  writeFileSync(
    join(folder, "TASK.md"),
    taskSource(
      folder,
      task,
      projectRootOf(worldRoot, task.project),
      contracts.map((contract) => contractFor(wording, contract)),
    ),
  );
}
store.close();
writeFileSync(planPath, JSON.stringify({ runs: [...planned, ...added] }));
console.log(`${added.length} runs added, ${planned.length + added.length} in all`);
process.exit();
