import { describe, expect, it } from "vitest";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";

/* What `db:redact --apply` says about the file, from what the redaction answered (#659). */

async function said(language: "zh-TW" | "en-US", fileRewritten: boolean): Promise<string> {
  const lines: string[] = [];
  const code = await runDatabaseCli(["redact", "--apply"], {
    language,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
    runRedaction: () => ({
      mode: "applied",
      backupFileName: "before.sqlite",
      fileRewritten,
      affectedSessions: 1,
      redactions: { total: 1, byKind: { github_token: 1 } },
    }),
  });
  expect(code).toBe(0);
  return lines.join("\n");
}

describe("redaction and the database file, as the CLI says it", () => {
  it("says the content is gone only when the file was rewritten", async () => {
    expect(await said("zh-TW", true)).toContain("已從資料庫檔案中清除");
    expect(await said("en-US", true)).toContain("no longer in it");
    const zh = await said("zh-TW", false);
    expect(zh).toContain("檔案整理沒有完成");
    expect(zh).toContain("db:maintain");
    expect(zh).not.toContain("已清除");
    expect(zh).not.toContain("中清除");
    const en = await said("en-US", false);
    expect(en).toContain("could not be rewritten");
    expect(en).not.toContain("no longer in it");
  });
});
