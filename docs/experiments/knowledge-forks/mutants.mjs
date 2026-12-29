// Applies one wrong version at a time to the product and runs the fork tests; each has to fail. It edits the product
// files of the checkout it is given and puts them back, so give it a worktree of its own (installed, with core, schema
// and project-policy built): node docs/experiments/knowledge-forks/mutants.mjs <worktree> <k>/<n> [part of a name]
import console from "node:console";
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const [root, share, only] = process.argv.slice(2);
const [k, n] = share.split("/").map(Number);
const F = "packages/storage/src/knowledge-forks.ts", K = "packages/storage/src/knowledge-service.ts";
const T = "packages/storage/src/project-data-transfer.ts", A = "packages/storage/src/attention-service.ts";
const REFUSED = "if (fork.branches.length < 2 || seen.size !== ruleIds.length || !ruleIds.every((id) => seen.has(id))) {";
const H = "packages/storage/src/knowledge-review-hint.ts", U = "packages/storage/src/unreported-knowledge.ts", R = "packages/storage/src/agent-review-service.ts";
const BRANCHES = "return node.children.map((child) => ({ id: child.row.id, ...child.under })).filter((branch) => branch.count > 0);";
const COVERS = "return branches.every(({ id }) => {", DECIDED = "node.decided = { places, ...(node.decided ? { above: node.decided } : {}) };";
const WALKED = "while (decided && !this.covers(decided.places, branches)) decided = decided.above;";
const PLANNED = "  const { held, opened: forks } = importForks(", SUPERSEDED = "SELECT id FROM knowledge WHERE supersedes_id = ? AND status = 'active' AND id <> ?";
const MUTANTS = [
  ["模型 1 匯入時自動封存較舊的一條", T, PLANNED, `  for (const row of planned.values()) if (row.supersedesId && row.status === "active")
    superseded.push(...db.prepare("${SUPERSEDED}").all(row.supersedesId, row.id).map(({ id }) => id));
${PLANNED}`],
  ["模型 2 任何一次裁決就永遠不問", F, COVERS, "return places.length > 0 || branches.every(({ id }) => {"],
  ["模型 3 幾次裁決拼成一個集合", F, DECIDED, "node.decided = { places: [...places, ...(node.decided?.places ?? [])].sort((left, right) => left - right) };"],
  ["模型 4 任兩條裁決過就算這兩條", F, WALKED, `const all: Decided[] = [];
      for (let each = decided; each; each = each.above) all.push(each);
      if (!branches.every((x) => branches.every((y) => all.some(({ places }) => this.covers(places, [x, y]))))) decided = undefined;`],
  ["模型 5 集合要相等，不是涵蓋", F, COVERS, "return places.length === branches.length && branches.every(({ id }) => {"],
  ["模型 6 已封存的取代也算分支", F, BRANCHES, BRANCHES.replace("branch.count > 0", "true")],
  ["模型 7 三條以上才算分岔", F, "return branches.length > 1 ? [{", "return branches.length > 2 ? [{"],
  ["模型 8 裁決不跟著匯出檔走", T, `      addPlan(table, row, "add");\n    }\n  }`, `      if (table === "knowledge_audit" && String(row.changed_fields_json).includes("keptSuccessorIds")) { addPlan(table, row, "skip"); continue; }
      addPlan(table, row, "add");\n    }\n  }`],
  ["模型 9 只保留最後一次裁決", F, DECIDED, "node.decided = { places };"],
  ["模型 10 用舊清單裁決，存成新的", K, REFUSED, `if (fork.branches.length < 2 || ![...seen].every((id) => this.db.prepare("SELECT 1 FROM knowledge WHERE id = ?").get(id))) {`],
  ["模型 11 寫新的取代時，被取代的那條沒封存", K, "        if (superseded) {\n          const archived", "        if (superseded && false) {\n          const archived"],
  ["模型 12 只告訴最新的那一條", F, `if (sourceId !== undefined && node.row.status === "active")`, `if (sourceId !== undefined && node.row.status === "active" && ids.every((id) => id < node.row.id))`],
  ["M1a 送來的清單用分支比對", K, REFUSED, "if (fork.branches.length < 2 || !fork.branches.every((b) => seen.has(b.id) || b.ruleIds.some((id) => seen.has(id)))) {"],
  ["M1b 提醒的版本是分支", [[F, "    ruleIds,\n    newestRuleAt", "    ruleIds, branchIds: fork.branches.map(({ id }) => id),\n    newestRuleAt"], [A, "related: fork.ruleIds };", "related: fork.branchIds };"]]],
  ["M1c 任何清單都接受", K, REFUSED, "if (fork.branches.length < 2) {"],
  ["M1d 歷程只存有效規則，不存分支", K, "[...new Set([...fork.branches.map(({ id }) => id), ...ruleIds])]", "ruleIds"],
  ["M1e 從不接受裁決", K, REFUSED, "if (seen) {"],
  ["自選 1 只看直接取代是否有效", F, BRANCHES, BRANCHES.replace("branch.count > 0", `this.nodes.get(branch.id)!.row.status === "active"`)],
  ["自選 2 只說最近的一個分岔", [[F, "    ids.push(...above.ids.slice(0, NAMED_LIMIT - ids.length));\n", ""], [F, " + above.total }", " }"]]],
  ["自選 3 提醒的版本只有筆數", A, "related: fork.ruleIds };", "related: [String(fork.ruleIds.length)] };"],
  ["自選 4 匯入預覽沒看檔案裡的裁決", F, "    for (const row of imported.history) {", "    for (const row of [] as ProjectDataRow[]) {"],
  ["自選 5 匯入預覽把已知的分岔也算進去", F, "return rulesOf(fork).every((id) => seen.has(id)) ? [] : [fork.id];", "return [fork.id];"],
  ["自選 6 匯入預覽沒看匯入會封存的項目", F, "  for (const id of archived) {", "  for (const id of []) {"],
  ["自選 7 重複裁決再寫一次歷程", K, "if (!fork.open) return { ...kept, duplicate: true };", ""],
  ["自選 8 圈上的關係也算取代", F, "circular.has(id) ? undefined : previous(id)", "previous(id)"],
  ["自選 9 衝突說明沒提分岔", T, "entry.reason = `${entry.reason}${FORK_REASON}`", "void 0"],
  ["自選 10 通到圈上的關係也不算", F, "position >= met", "position >= 0"],
  ["紅隊 1 標示點名已封存的規則", F, "ids.push(...this.names(branch, NAMED_LIMIT - ids.length));", "ids.push(branch.id);"],
  ["紅隊 2 接受取代之前讀到的清單", K, REFUSED, "if (fork.branches.length < 2 || ![...seen].every((id) => ruleIds.includes(id) || fork.branches.some((branch) => branch.id === id))) {"],
  ["紅隊 5 匯入時用本機時鐘封存較舊的一條", T, PLANNED, `  for (const row of planned.values()) if (row.supersedesId && row.status === "active")
    superseded.push(...db.prepare("${SUPERSEDED} AND created_at <= ?").all(row.supersedesId, row.id, new Date().toISOString()).map(({ id }) => id));
${PLANNED}`],
  ["紅隊 6 復原後沒有封存前一版", K, "archiveKnowledge(this.db, supersededKnowledge(this.db, [next.id]), updatedAt)", "archiveKnowledge(this.db, [], updatedAt)"],
  ["標示 1 收尾的審查提示沒說", H, "forks.has(id)", "false"],
  ["標示 2 收尾的未回報清單沒說", U, "forks.has(id)", "false"],
  ["標示 3 接替的那條沒說", R, "forks.has(successor.id)", "false"],
  ["標示 4 Agent 審查的那條沒說", R, "...(record.forkedWith ? { forked: true } : {}),", ""],
  ["標示 5 待處理清單有疑慮的那條沒說", A, "rules.has(item.id)", "false"],
];
MUTANTS.forEach(([name, ...change], index) => {
  if (index % n !== k || (only && !name.includes(only))) return;
  const edits = Array.isArray(change[0]) ? change[0] : [change];
  const before = new Map();
  for (const [file, from, to] of edits) {
    const text = readFileSync(`${root}/${file}`, "utf8");
    if (!before.has(file)) before.set(file, text);
    if (text.split(from).length !== 2) { console.log(`?? ${name}: ${text.split(from).length - 1} places`); return; }
    writeFileSync(`${root}/${file}`, text.replace(from, () => to));
  }
  const run = (test) =>
    spawnSync(
      "pnpm",
      ["--filter", "@work-intelligence/storage", "exec", "vitest", "run", "--root", "../..", "--config", "packages/storage/vitest.config.ts", test, "--bail=1"],
      { cwd: root, encoding: "utf8" },
    );
  const said = [];
  for (const test of ["knowledge-forks.test.ts", "knowledge-forks-random.test.ts", "knowledge-verdicts.test.ts"]) {
    const { status, stdout } = run(`tests/storage/${test}`);
    const failed = /× (.*?) \d+ms/.exec(stdout)?.[1];
    const why = /(?:Caused by: )?(AssertionError|TypeError|Error|RangeError|SyntaxError): (?!History)(.*)/.exec(stdout.slice(stdout.indexOf("Caused by") >= 0 ? stdout.indexOf("Caused by") : 0));
    said.push(status === 0 ? "綠" : `紅（${failed ?? "?"}；${(why?.[0] ?? "").slice(0, 110)}）`);
  }
  for (const [file, text] of before) writeFileSync(`${root}/${file}`, text);
  console.log(`${said.some((s) => s[0] === "紅") ? "紅" : "沒變紅"}｜${name}｜指定案例 ${said[0]}｜隨機歷史 ${said[1]}｜裁決 ${said[2]}`);
});
