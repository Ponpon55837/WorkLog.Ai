// The MCP process's own language (#724): the two output-language directives and the prompts. 繁體中文 is checked against
// fixed strings and hashes taken from the build before this change (bd5847fb), never against the product's own tables.
// English is checked on a real process over stdio, with nothing recorded and an English system locale.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { knowledgePageContract, reportSynthesisContract } from "../../apps/mcp/src/contracts.js";

const ENTRY = fileURLToPath(new URL("../../apps/mcp/src/index.ts", import.meta.url));
const TSX = pathToFileURL(
  createRequire(new URL("../../apps/server/package.json", import.meta.url)).resolve("tsx/esm"),
).href;

const PROMPT_CALLS: Record<string, { name: string; arguments: Record<string, string> }> = {
  finalize: { name: "finalize-work", arguments: {} },
  none: { name: "synthesize-report", arguments: {} },
  day: { name: "synthesize-report", arguments: { period: "day" } },
  week: { name: "synthesize-report", arguments: { period: "week" } },
  month: { name: "synthesize-report", arguments: { period: "month" } },
  quarter: { name: "synthesize-report", arguments: { period: "quarter" } },
  year: { name: "synthesize-report", arguments: { period: "year" } },
  custom: { name: "synthesize-report", arguments: { period: "custom" } },
  customFrom: { name: "synthesize-report", arguments: { period: "custom", from: "2026-01-01" } },
  customTo: { name: "synthesize-report", arguments: { period: "custom", to: "2026-02-01" } },
  customBoth: { name: "synthesize-report", arguments: { period: "custom", from: "2026-01-01", to: "2026-02-01" } },
};

const BASELINE_PROMPTS: Record<string, string> = {
  finalize:
    "請把這次完成的工作記錄到 Work Intelligence：先用帶 projectRoot、任務與實際變更路徑的 work_get_context 呼叫一次，同時確認這個 workspace 是「記錄中」並取得相關未結項（不必另查記錄狀態）；檢查實際的 worktree／diff 與驗證結果，只保存確認過的事實，然後用五段 workSummary 完成 finalize。",
  none: "請整理 Work Intelligence 的週報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  day: "請整理 Work Intelligence 的日報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  week: "請整理 Work Intelligence 的週報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  month:
    "請整理 Work Intelligence 的月報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  quarter:
    "請整理 Work Intelligence 的季報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  year: "請整理 Work Intelligence 的年報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。",
  custom:
    "請整理 Work Intelligence 的自訂期間報告（起日未提供 至 迄日未提供）：建立或取得完全相同區間的報告提煉請求，再讀取 context、依涵蓋長度與工作性質歸納繁體中文摘要，並附上來源 Session 後存回。",
  customFrom:
    "請整理 Work Intelligence 的自訂期間報告（2026-01-01 至 迄日未提供）：建立或取得完全相同區間的報告提煉請求，再讀取 context、依涵蓋長度與工作性質歸納繁體中文摘要，並附上來源 Session 後存回。",
  customTo:
    "請整理 Work Intelligence 的自訂期間報告（起日未提供 至 2026-02-01）：建立或取得完全相同區間的報告提煉請求，再讀取 context、依涵蓋長度與工作性質歸納繁體中文摘要，並附上來源 Session 後存回。",
  customBoth:
    "請整理 Work Intelligence 的自訂期間報告（2026-01-01 至 2026-02-01）：建立或取得完全相同區間的報告提煉請求，再讀取 context、依涵蓋長度與工作性質歸納繁體中文摘要，並附上來源 Session 後存回。",
};

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

/** A real MCP process: its own config and database, the locale given, and the recorded language when one is named. */
async function connect(recorded: "zh-TW" | undefined) {
  const directory = mkdtempSync(join(tmpdir(), "wi-mcp-text-"));
  directories.push(directory);
  if (recorded) writeFileSync(join(directory, "display-language.json"), JSON.stringify({ language: recorded }));
  const env = { ...(process.env as Record<string, string>) };
  delete env.LC_ALL;
  delete env.LC_MESSAGES;
  Object.assign(env, {
    LANG: "en_US.UTF-8",
    WORK_INTELLIGENCE_CONFIG_DIR: directory,
    WORK_INTELLIGENCE_DB: join(directory, "work-intelligence.sqlite"),
  });
  const client = new Client({ name: "mcp-language-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["--import", TSX, ENTRY], env, stderr: "ignore" }),
  );
  return client;
}

async function prompts(client: Client) {
  const texts: Record<string, string> = {};
  for (const [key, call] of Object.entries(PROMPT_CALLS)) {
    const [message] = (await client.getPrompt(call)).messages;
    texts[key] = (message!.content as { text: string }).text;
  }
  return texts;
}

async function contract(client: Client, operation: string) {
  const uri = `work-intelligence://agent/tool-contracts/${operation}`;
  return ((await client.readResource({ uri })).contents[0] as { text: string }).text;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the directives and prompts in 繁體中文", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect("zh-TW");
  }, 60_000);
  afterAll(() => client.close());

  it("keep both output-language contracts byte for byte as before", () => {
    expect(sha256(reportSynthesisContract("zh-TW"))).toBe(
      "66ad0ea7741a8b823e803c33f31da4b257536b0abb77ee291517758126d6e98a",
    );
    expect(sha256(knowledgePageContract("zh-TW"))).toBe(
      "d8f9067f59b3c2b48321df9c7faedc1cb787bedca6841f2a60d4db736191799b",
    );
  });

  it("serve those contracts to the Agent", async () => {
    expect(await contract(client, "work_get_report_context")).toContain("write Traditional Chinese by default and");
    expect(await contract(client, "work_save_report_summary")).toContain("write Traditional Chinese by default and");
    expect(await contract(client, "work_save_knowledge_page")).toContain("Write Traditional Chinese by default, in");
  });

  it("answer every prompt byte for byte as before", async () => {
    expect(await prompts(client)).toEqual(BASELINE_PROMPTS);
  });
});

describe("with nothing recorded and an English system locale", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(undefined);
  }, 60_000);
  afterAll(() => client.close());

  it("lists instructions, tools and prompts, and answers every prompt, with no Chinese outside the exceptions", async () => {
    const tools = (await client.listTools()).tools;
    // Exceptions: field descriptions of an inputSchema, and the marker a section without sources is written with.
    const listed = JSON.stringify(
      [client.getInstructions(), tools, (await client.listPrompts()).prompts, await prompts(client)],
      function (this: unknown, key, value: unknown) {
        return key === "description" && typeof value === "string" && "type" in (this as object) ? undefined : value;
      },
    ).replaceAll("資料不足", "");
    expect(listed.match(/\p{Script=Han}+/gu)).toBeNull();
    expect(listed).toContain("Please organize the Work Intelligence weekly report");
  });

  it("writes in the existing text's language, else the user's, else English", async () => {
    for (const operation of ["work_get_report_context", "work_save_report_summary"]) {
      const text = await contract(client, operation);
      expect(text).toContain("write in the existing report's language, else the user's, else English, and");
      expect(text).not.toContain("Traditional Chinese");
    }
    const page = await contract(client, "work_save_knowledge_page");
    expect(page).toContain("Write in the existing page's language, else the user's, else English, in");
    expect(page).not.toContain("Traditional Chinese");
  });
});
