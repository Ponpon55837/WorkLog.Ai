// db:redact says what a stored list and its rows did to each other: counts only, in the preview as what will happen.
import { expect, it } from "vitest";
import { runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";

const run = async (args: string[]) => {
  const lines: string[] = [];
  const deps: DatabaseCliDependencies = {
    runRedaction: (apply) => ({
      mode: apply ? "applied" : "dry_run",
      affectedSessions: 1,
      redactions: { total: 1, byKind: { private_block: 1 } },
      lists: { followedItems: 2, listedBlocksKept: 3, followedRows: 4, unpairedTags: 5 },
    }),
    log: (message) => lines.push(message),
    error: (message) => lines.push(message),
  };
  expect(await runDatabaseCli(["redact", ...args], deps)).toBe(0);
  return lines.join("\n");
};

it("prints a line per count, and the reminder when the summary is named without both list columns", async () => {
  const applied = await run(["--apply"]);
  expect(applied).toContain("另外更新了 2 項摘要內容");
  expect(applied).toContain("3 筆現行項目含私密區塊，這次沒有處理");
  expect(applied).toContain("4 筆現行未結事項（或決策）跟著摘要一起更新");
  expect(applied).toContain("5 筆含未成對的私密標籤");
  expect(applied).not.toContain("已退出的舊項目");
  const preview = await run([]);
  expect(preview).toContain("另外會更新 2 項摘要內容");
  expect(preview).toContain("4 筆現行未結事項（或決策）會跟著摘要一起更新");

  const summary = ["--private-blocks", "--field", "sessions.work_summary_json"];
  expect(await run(summary)).toContain("已退出的舊項目");
  expect(await run([...summary, "--field", "outstanding_items.text"])).toContain("已退出的舊項目");
  expect(
    await run([...summary, "--field", "outstanding_items.text", "--field", "session_decisions.text"]),
  ).not.toContain("已退出的舊項目");
  expect(await run(["--private-blocks", "--all"])).not.toContain("已退出的舊項目");
});
