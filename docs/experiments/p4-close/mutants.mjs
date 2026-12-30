// Puts one wrong version at a time into the product and runs the acceptance test that has to catch it (phase 4 close-out).
// It edits the product files of the checkout it is given and puts them back, so give it a worktree of its own, installed:
//   git worktree add --detach <worktree> HEAD && pnpm -C <worktree> install --offline
//   pnpm -C <worktree> build
//   node docs/experiments/p4-close/mutants.mjs <worktree> [part of a name, such as "#706"]
// `red` is the start of the title that has to fail; a run that fails to load, or fails elsewhere only, is not a catch.
import console from "node:console";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [given, only = ""] = process.argv.slice(2);
if (!given) throw new Error("Usage: node docs/experiments/p4-close/mutants.mjs <worktree> [part of a name]");
const root = resolve(given);
const S = "packages/storage/src/";
const LOCATION = `${S}checkout-location.ts`,
  PAGES = `${S}knowledge-page-service.ts`;
const REVIEW = `${S}agent-review-service.ts`,
  STREAM = `${S}project-data-export-stream.ts`;
const RECEIPT = "apps/mcp/src/finalize-receipt.ts",
  GATE = "packages/project-policy/src/index.ts";
const VIOLATIONS = `${S}foreign-key-violations.ts`,
  SOURCES = `${S}report-source-states.ts`;
const TRANSFER = `${S}project-data-transfer.ts`;

/** [name, project, test files, start of the title that has to fail, ...[file, from, to]] */
const MUTANTS = [
  [
    "#665 還原時，備份原有的斷裂參照也算新增",
    "storage",
    ["restore-violations"],
    "a backup of schema 45",
    [VIOLATIONS, "if (count > (before.get(violation) ?? 0)) return false;", "if (count > 0) return false;"],
  ],
  [
    "#665 說不出少了幾筆",
    "server",
    ["orphan-restore"],
    "restores the backups made before and after the upgrade of schema 45",
    [
      VIOLATIONS,
      "for (const count of violations.values()) total += count;",
      "for (const _count of violations.values()) total += 0;",
    ],
  ],
  [
    "#735 沒超過上限也改寫每一列",
    "storage",
    ["project-data-export-bytes"],
    "",
    [
      STREAM,
      `writer.writeRow(\`\${index === 0 ? "" : ","}\${JSON.stringify(written)}\`);`,
      `writer.writeRow(\`\${index === 0 ? "" : ","}\${JSON.stringify({ ...written, checked: true })}\`);`,
    ],
  ],
  [
    "#735 剛好等於上限也算超過",
    "storage",
    ["project-data-export-bytes"],
    "",
    [
      "packages/core/src/project-data-limits.ts",
      "if (value.length > MAX_PROJECT_DATA_VALUE_LENGTH)",
      "if (value.length >= MAX_PROJECT_DATA_VALUE_LENGTH)",
    ],
  ],
  [
    "#567 逐筆查來源",
    "storage",
    ["report-presentation-sources"],
    "keeps the whole source list through the published cap",
    [
      SOURCES,
      "  return db\n    .prepare(\n      `SELECT ids.value AS id, s.id IS NOT NULL AS here",
      "  if (ids.length > 1) return ids.flatMap((id) => readReportSourceRows(db, [id]));\n  return db\n    .prepare(\n      `SELECT ids.value AS id, s.id IS NOT NULL AS here",
    ],
  ],
  [
    "#567 每次都把所有來源標成有更新",
    "storage",
    ["report-presentation-sources"],
    "names the changed source of either project",
    [
      SOURCES,
      `return row.content_seq! > read.read_revision ? "changed" : undefined;`,
      `return rows.some((each) => each.content_seq! > read.read_revision!) ? "changed" : undefined;`,
    ],
  ],
  [
    "#567 不說來源的專案已停止追蹤",
    "storage",
    ["report-presentation-sources"],
    "names the source of a project that is paused",
    [SOURCES, `    if (!row.tracked) return "untracked";\n`, ""],
  ],
  [
    "#567 單一專案的報告收下別的專案的來源",
    "storage",
    ["report-presentation-sources"],
    "is refused for one project",
    [`${S}report-presentation-service.ts`, "row.project_id !== null && rows.some(", "false && rows.some("],
  ],
  [
    "#579 重新載入時不讀網址裡的驗證篩選",
    "e2e",
    ["report-layout"],
    "the partially verified number opens the Sessions it counts, also after a reload",
    [
      "apps/web/src/views/SessionsView.vue",
      `useRouteQuery(\n  "verification",`,
      `if ((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type !== "reload") useRouteQuery(\n  "verification",`,
    ],
  ],
  [
    "#609 預覽沒說會新增待更新請求",
    "storage",
    ["knowledge-page-requests"],
    "previews what it then does",
    [
      TRANSFER,
      "    additions: counts.add,\n    skipped: counts.skip,",
      "    additions: { ...counts.add, knowledge_page_update_requests: 0 },\n    skipped: counts.skip,",
    ],
  ],
  [
    "#609 兩份不同時一律收下檔案的那一份",
    "storage",
    ["knowledge-page-requests"],
    "are the union of both, an answer on either side counting",
    [
      `${S}page-request-import.ts`,
      `return there !== null && (here === null || there < here) ? "newer" : "keep";`,
      `return "newer";`,
    ],
  ],
  [
    "#698 G3 已檢查游標可以越過讀取送出的範圍",
    "mcp",
    ["agent-review-bounds-entry"],
    "does not check a Knowledge page past",
    [PAGES, "      if (!withinRead(read, checked)) return CURSOR_PAST_READ_RESULT;\n", ""],
  ],
  [
    "#698 G3 儲存時的游標可以越過讀取送出的範圍",
    "storage",
    ["knowledge-page-token-checks"],
    "does not let a section update say it checked past",
    [
      PAGES,
      `return "outcome" in cursor || withinRead(read, cursor) ? cursor : CURSOR_PAST_READ_RESULT;`,
      "return cursor;",
    ],
  ],
  [
    "#698 G4 裁決不必帶讀到的指紋",
    "mcp",
    ["agent-review-bounds-entry"],
    "sends a long rule whole",
    [REVIEW, `    if (verdict.seen !== this.seenOf(item)) return { outcome: "not_read" };\n`, ""],
  ],
  [
    "#698 G4 被截短的項目仍附指紋",
    "storage",
    ["agent-verdict-read"],
    "K19 a candidate whose text is cut",
    [REVIEW, "if (JUDGED_FIELDS.some((field) => item[field] !== entry.item[field])) delete item.seen;", ""],
  ],
  [
    "#698 一般工具繞過：不必帶讀到的指紋",
    "mcp",
    ["agent-review-bounds-entry"],
    "asks for what was read before a general tool",
    [`${S}agent-verdicts.ts`, `    if (!review) return { refusal: "review_needed", knowledgeId: id };\n`, ""],
  ],
  [
    "#698 一般工具繞過：舊的指紋也收",
    "storage",
    ["agent-verdict-general-tool"],
    "",
    [
      `${S}agent-verdicts.ts`,
      `  if (review && review.seen !== readKnowledgeRevision(db, named)) return { refusal: "read_again", knowledgeId: named };\n`,
      "",
    ],
  ],
  [
    "#706 把 worktree 報成主 checkout",
    "mcp",
    ["checkout-source-entry", "checkout-position"],
    "",
    [LOCATION, "        label = `linked:${name}`;", `        label = "main";`],
  ],
  [
    "#706 無法確認時預設為主 checkout",
    "mcp",
    ["checkout-source-entry", "checkout-position"],
    "",
    [LOCATION, `(location.kind === "main" && location.census === "sole")`, `location.kind === "main"`],
  ],
  [
    "#706 說不出位置時報成主 checkout",
    "mcp",
    ["checkout-position"],
    "",
    [
      `${S}work-position.ts`,
      `gitOmitted ? { checkout: "unconfirmed", gitOmitted } : { checkout: "none" }`,
      `gitOmitted ? { checkout: "main", gitOmitted } : { checkout: "none" }`,
    ],
  ],
  [
    "#706 讀取時丟掉來源",
    "mcp",
    ["checkout-source-entry", "checkout-position"],
    "",
    [`${S}session-source.ts`, `return stored ?? "unknown";`, `return "unknown";`],
  ],
  [
    "#706 拿主 checkout 的 HEAD 回報給 worktree",
    "mcp",
    ["checkout-source-entry", "checkout-position"],
    "",
    [
      LOCATION,
      "standIn(canonicalRoot, grant?.checkoutRoot ?? canonicalRoot)",
      "standIn(canonicalRoot, project?.rootPath ?? canonicalRoot)",
    ],
  ],
  [
    "#706 拿掉身分判定：複製來的指標檔也算 worktree",
    "storage",
    ["checkout-observation"],
    "",
    [LOCATION, "        named !== undefined &&\n        named === real(dotGit)", "        true"],
  ],
  [
    "#706 拿掉身分判定：指到別人儲存庫的資料夾也算",
    "mcp",
    ["checkout-knowledge-transfer"],
    "a folder whose .git points into the main checkout",
    [LOCATION, "  if (!verified?.includes(realRoot!)) return undefined;", "  if (!verified) return undefined;"],
  ],
  [
    "#706 拿掉範圍檢查：沒開啟的 worktree 也能讀寫",
    "mcp",
    ["checkout-knowledge-transfer"],
    "a worktree the project does not follow",
    [GATE, "return grant.followWorktrees && grant.checkoutRoot === null;", "return true;"],
  ],
  [
    "#706 讀錯 checkout 的 HEAD：之後完成時讀登記的資料夾",
    "mcp",
    ["checkout-knowledge-transfer", "checkout-identity"],
    "",
    [LOCATION, "  return folderOfLabel(root, label);\n}", "  return root;\n}"],
  ],
  [
    "#706 pending 回成空結果",
    "mcp",
    ["checkout-source-entry"],
    "a record not indexed yet",
    [
      `${S}search-repository.ts`,
      "return unreadable(completeness as PendingCompleteness);",
      `return unreadable({ state: "complete" } as never);`,
    ],
  ],
  [
    "#706 未授權回成空結果",
    "mcp",
    ["checkout-knowledge-transfer"],
    "a worktree the project does not follow",
    ["apps/mcp/src/receipt-blocks.ts", `  if (result.cause) receipt.put("cause", result.cause);\n`, ""],
  ],
  [
    "#706 沒寫入時回條仍標成功",
    "mcp",
    ["checkout-knowledge-transfer"],
    "a worktree the project does not follow",
    [
      RECEIPT,
      `if (result.outcome === "skipped") return skippedReceipt(result, around);`,
      `if (result.outcome === "skipped") return { ...skippedReceipt(result, around), outcome: "finalized" };`,
    ],
  ],
  [
    "#706 被拒絕時回條仍標成功",
    "mcp",
    ["finalize-receipt-bound"],
    "refusals and a skip say what they are",
    [
      RECEIPT,
      `  receipt.put("outcome", "rejected");\n  receipt.put("code", result.code);\n  receipt.put("field", result.field);\n  if (result.ids) receipt.put("ids", count(result.ids.length));\n  putServer(receipt, around.server);\n  return receipt.value;`,
      `  receipt.put("outcome", "rejected");\n  receipt.put("code", result.code);\n  receipt.put("field", result.field);\n  if (result.ids) receipt.put("ids", count(result.ids.length));\n  putServer(receipt, around.server);\n  return { ...receipt.value, outcome: "finalized" };`,
    ],
  ],
];

const reports = mkdtempSync(join(tmpdir(), "p4-close-mutants-"));

/** The one browser test the web's wrong versions need, on the web as it is built from the sources now. */
function runBrowser(tests, title) {
  const built = spawnSync("pnpm", ["--filter", "@work-intelligence/web", "build"], { cwd: root, encoding: "utf8" });
  if (built.status !== 0) return { loaded: false, red: [] };
  const { stdout } = spawnSync(
    "pnpm",
    ["exec", "playwright", "test", "--project=chromium", "--trace=off", "--reporter=json", "-g", title, ...tests],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const specs = [];
  const collect = ({ specs: own = [], suites = [] }) => (specs.push(...own), suites.forEach(collect));
  collect(JSON.parse(stdout.slice(stdout.indexOf("{"))));
  // A browser that does not start fails every test: that says nothing of the product.
  const started = specs.every(({ tests: runs }) =>
    runs.every(({ results }) => results.every(({ error }) => !/browserType\.launch/.test(error?.message ?? ""))),
  );
  return { loaded: specs.length > 0 && started, red: specs.filter(({ ok }) => !ok).map((spec) => spec.title) };
}

/** The titles that failed, and whether every file loaded. */
function run(project, tests, title) {
  if (project === "e2e") return runBrowser(tests, title);
  const folder = `${project === "storage" ? "packages" : "apps"}/${project}`;
  const report = join(reports, "report.json");
  rmSync(report, { force: true });
  spawnSync(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      "../..",
      "--config",
      `${folder}/vitest.config.ts`,
      ...tests.map((test) => `tests/${project}/${test}.test.ts`),
      "--reporter=json",
      `--outputFile=${report}`,
    ],
    { cwd: join(root, folder), encoding: "utf8" },
  );
  const { testResults } = JSON.parse(readFileSync(report, "utf8"));
  return {
    loaded: testResults.length === tests.length && testResults.every((file) => file.assertionResults.length > 0),
    red: testResults.flatMap((file) =>
      file.assertionResults.filter(({ status }) => status === "failed").map(({ fullName }) => fullName),
    ),
  };
}

let missed = 0;
const say = (ok, text) => {
  if (!ok) missed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
};
const chosen = MUTANTS.filter(([name]) => name.includes(only));
try {
  // Every test is green on the product as it is, or its red below says nothing.
  for (const project of new Set(chosen.map((mutant) => mutant[1]))) {
    const tests = [...new Set(chosen.filter((mutant) => mutant[1] === project).flatMap((mutant) => mutant[2]))];
    const { loaded, red } = run(
      project,
      tests,
      project === "e2e" ? chosen.find((mutant) => mutant[1] === project)[3] : "",
    );
    say(loaded && red.length === 0, `${project}：沒有錯版時全部通過（${tests.join("、")}）${red.join(" | ")}`);
  }
  for (const [name, project, tests, title, ...edits] of chosen) {
    const before = new Map();
    try {
      for (const [file, from, to] of edits) {
        const text = readFileSync(join(root, file), "utf8");
        if (!before.has(file)) before.set(file, text);
        const places = text.split(from).length - 1;
        if (places !== 1) throw new Error(`${places} places in ${file}`);
        writeFileSync(
          join(root, file),
          text.replace(from, () => to),
        );
      }
      const { loaded, red } = run(project, tests, title);
      const caught = red.filter((each) => each.includes(title));
      say(
        loaded && caught.length > 0,
        `${name}：${loaded ? "" : "沒有載入，"}${red.length} 個測試紅；${(caught[0] ?? red[0] ?? "").slice(0, 160)}`,
      );
    } catch (error) {
      say(false, `${name}：${error.message}`);
    } finally {
      for (const [file, text] of before) writeFileSync(join(root, file), text);
    }
  }
  if (chosen.some((mutant) => mutant[1] === "e2e")) {
    spawnSync("pnpm", ["--filter", "@work-intelligence/web", "build"], { cwd: root });
  }
} finally {
  rmSync(reports, { recursive: true, force: true });
}
console.log(missed === 0 ? `${chosen.length} 個錯版全部被抓到。` : `${missed} 項不符。`);
process.exitCode = missed === 0 ? 0 : 1;
