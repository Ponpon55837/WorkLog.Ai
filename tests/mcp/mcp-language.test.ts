// The MCP process's own language (#724): the two output-language directives and the prompts. 繁體中文 is checked against
// fixed strings and hashes taken from the build before this change (bd5847fb), never against the product's own tables.
// English is checked on a real process over stdio. Each process gets its language from its own record file, so the
// machine's locale decides nothing here.
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { knowledgePageContract, QUOTED_TEXT, reportSynthesisContract } from "../../apps/mcp/src/contracts.js";
import enUS from "../../apps/web/src/i18n/locales/en-US.json" with { type: "json" };
import zhTW from "../../apps/web/src/i18n/locales/zh-TW.json" with { type: "json" };
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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

/** The only Chinese an English contract may hold. */
const CHINESE_IN_ENGLISH_CONTRACTS = [
  "資料不足", // the marker stored for a section without sources
  "整理未結項", // a trigger phrase a user may type
];

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

/** A real MCP process with its own config, database and recorded language. */
async function connect(language: "zh-TW" | "en-US") {
  const directory = makeTemporaryDirectory("wi-mcp-text-");
  directories.push(directory);
  writeFileSync(join(directory, "display-language.json"), JSON.stringify({ language }));
  const env = {
    ...(process.env as Record<string, string>),
    WORK_INTELLIGENCE_CONFIG_DIR: directory,
    WORK_INTELLIGENCE_DB: join(directory, "work-intelligence.sqlite"),
  };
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
      "08a80c217beeaafaa65bb9667518d04858457cf5f1cddd5f1abc7c2c7ff0b879",
    );
    expect(sha256(knowledgePageContract("zh-TW"))).toBe(
      "23162b0586094292e35717d900fb710027c6898e7b103929afdc06e7cb96f46c",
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

describe("the MCP process with English recorded", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect("en-US");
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

  it("has no Chinese in the tool contracts or the resource list beyond the listed words", async () => {
    const index = await client.readResource({ uri: "work-intelligence://agent/tool-contracts" });
    const indexText = (index.contents[0] as { text: string }).text;
    const operations = [...indexText.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]!);
    expect(operations.length).toBeGreaterThan(40);
    const texts = [indexText, JSON.stringify((await client.listResources()).resources)];
    for (const operation of operations) {
      // The exception for field descriptions covers the schema block only.
      const text = await contract(client, operation);
      texts.push(
        text.replace(/```json\n[\s\S]*?\n```/g, (block) => block.replace(/"description":"(?:[^"\\]|\\.)*"/g, "")),
      );
    }
    let listed = texts.join("\n");
    for (const word of CHINESE_IN_ENGLISH_CONTRACTS) {
      expect(listed, word).toContain(word);
      listed = listed.replaceAll(word, "");
    }
    expect(listed.match(/\p{Script=Han}+/gu)).toBeNull();
  });
});

describe("the screen labels the contracts quote", () => {
  it("are the Web UI's own, in both languages", () => {
    for (const [locale, messages] of [
      ["en-US", enUS],
      ["zh-TW", zhTW],
    ] as const) {
      const quoted = (label: keyof typeof QUOTED_TEXT) => QUOTED_TEXT[label][locale]().replaceAll('"', "");
      expect(quoted("openItemsLabel")).toBe(messages.common.statusOpenItems);
      expect(quoted("agentFilterLabel")).toBe(messages.knowledge.reviewFilterAgent);
      expect(quoted("newDataLabel")).toBe(messages.common.newDataAvailable);
      expect(quoted("cleanupRequest")).toBe(messages.outstanding.tidyOpenItems);
    }
  });
});
