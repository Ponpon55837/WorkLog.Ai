import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler, type ApiHandlerOptions } from "../../apps/server/src/server.js";
import { writeDisplayLanguage } from "../../scripts/entry/display-language.mjs";

// The server reads its allowed origins when it is loaded, and a built web app would leave the list empty.
vi.hoisted(() => {
  process.env.WORK_INTELLIGENCE_ALLOWED_ORIGINS = "http://localhost:5966";
});

const HEADER = "x-work-intelligence-locale";
const resources: Array<{ server: Server; store: WorkIntelligenceStore }> = [];
const file = join(process.env.WORK_INTELLIGENCE_CONFIG_DIR!, "display-language.json");

async function listen(options: ApiHandlerOptions = {}): Promise<{ port: number; url: string }> {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createServer(createApiHandler(store, options));
  resources.push({ server, store });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return { port: address.port, url: `http://127.0.0.1:${address.port}` };
}

/** `fetch` refuses to set Host, so the request is made by hand. */
function statusFor(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: "127.0.0.1", port, path: "/api/dashboard", headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode!));
    })
      .on("error", reject)
      .end();
  });
}

const recorded = (): string => (JSON.parse(readFileSync(file, "utf8")) as { language: string }).language;

beforeEach(() => {
  rmSync(file, { recursive: true, force: true });
  writeDisplayLanguage("zh-TW");
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { server, store } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

describe("the language a browser reports", () => {
  it("is recorded after the Host and Origin checks", async () => {
    const { url } = await listen();
    expect((await fetch(`${url}/api/dashboard`, { headers: { [HEADER]: "en-US" } })).status).toBe(200);
    expect(recorded()).toBe("en-US");
  });

  it.each([
    ["a refused Host", { host: "attacker.example" }, 421],
    ["a refused Origin", { origin: "http://attacker.example" }, 403],
  ])("is not recorded for %s", async (_name, headers, status) => {
    const { port } = await listen();
    expect(await statusFor(port, { ...headers, [HEADER]: "en-US" })).toBe(status);
    expect(recorded()).toBe("zh-TW");
  });

  it("is not recorded for a preflight, which lists the header as allowed", async () => {
    const { url } = await listen();
    const preflight = await fetch(`${url}/api/dashboard`, {
      method: "OPTIONS",
      headers: { origin: "http://localhost:5966", [HEADER]: "en-US" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toBe(`Content-Type,${HEADER}`);
    expect(recorded()).toBe("zh-TW");
  });

  it("is not recorded behind a desktop App, which decides the language itself", async () => {
    const { url } = await listen({ desktop: { onOpenAgentSetup: vi.fn() } });
    expect((await fetch(`${url}/api/dashboard`, { headers: { [HEADER]: "en-US" } })).status).toBe(200);
    expect(recorded()).toBe("zh-TW");
  });

  it.each(["en", "zh-CN", "en-US, zh-TW"])("ignores the value %s", async (value) => {
    const { url } = await listen();
    await fetch(`${url}/api/dashboard`, { headers: { [HEADER]: value, "accept-language": "en-US" } });
    expect(recorded()).toBe("zh-TW");
  });

  it("does not fail the request when it cannot be recorded, and says so once", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    rmSync(file);
    mkdirSync(join(file, "occupied"), { recursive: true });
    const { url } = await listen();
    for (let request = 0; request < 3; request += 1) {
      expect((await fetch(`${url}/api/dashboard`, { headers: { [HEADER]: "en-US" } })).status).toBe(200);
    }
    // Every request carries the language; one line says it, not one per request.
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("[work-intelligence] the display language could not be recorded");
  });
});

describe("the language of an answer", () => {
  const date = "2031-03-10";
  const ZH = `${date} 至 ${date} 沒有可彙整的完成工作。`;
  const EN = `There is no completed work to summarize from ${date} to ${date}.`;

  async function summaries(url: string, query: string, headers: Record<string, string>): Promise<string[]> {
    const report = await (await fetch(`${url}/api/reports?period=day&date=${date}${query}`, { headers })).json();
    const exported = await (
      await fetch(`${url}/api/reports/export?period=day&date=${date}&format=json${query}`, { headers })
    ).json();
    return [(report as { periodSummary: string }).periodSummary, (exported as ExportAnswer).report.periodSummary];
  }
  type ExportAnswer = { report: { periodSummary: string } };

  it("follows the request's locale, then its header, then the recorded language", async () => {
    // A desktop server writes nothing, so the header and the recorded language can differ.
    const { url } = await listen({ desktop: { onOpenAgentSetup: vi.fn() } });
    expect(await summaries(url, "", {})).toEqual([ZH, ZH]);
    expect(await summaries(url, "", { [HEADER]: "en-US" })).toEqual([EN, EN]);
    expect(await summaries(url, "&locale=en-US", { [HEADER]: "zh-TW" })).toEqual([EN, EN]);
    expect(await summaries(url, "&locale=zh-TW", { [HEADER]: "en-US" })).toEqual([ZH, ZH]);
    expect(await summaries(url, "&locale=fr", { [HEADER]: "en-US" })).toEqual([EN, EN]);
    expect(await summaries(url, "&locale=fr", {})).toEqual([ZH, ZH]);
    writeDisplayLanguage("en-US");
    expect(await summaries(url, "", {})).toEqual([EN, EN]);
  });

  it("is the system's when nothing was recorded or reported", async () => {
    rmSync(file);
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...original.call(this), locale: "en-US" };
    });
    const { url } = await listen();
    expect(await summaries(url, "", {})).toEqual([EN, EN]);
  });

  /** The answers with a sentence the product wrote, each with the zh-TW text it always had. */
  const ANSWERS: Array<{ name: string; path: string; body?: object; field: string; zh: string; en: string }> = [
    {
      name: "a path between nodes that are not there",
      path: "/api/graph/path?from=session:x&to=session:y",
      field: "reason",
      zh: "這個範圍內找不到節點（可能不存在、已作廢，或不屬於記錄中的專案）：session:x、session:y。",
      en: "Not found in this scope (it may not exist, be voided, or belong to a project that is not tracked): session:x, session:y.",
    },
    {
      name: "a backfill with nothing to do",
      path: "/api/backfill/metadata-requests",
      body: { idempotencyKey: "synthetic-backfill" },
      field: "reason",
      zh: "目前沒有需要回補的 metadata。",
      en: "No metadata needs to be backfilled now.",
    },
    {
      name: "a staged import that is gone",
      path: "/api/import/staged/00000000-0000-4000-8000-000000000000/preview",
      body: {},
      field: "error",
      zh: "暫存的匯入檔已過期或不存在；請重新選擇檔案。",
      en: "The uploaded import file has expired or does not exist. Choose the file again.",
    },
  ];

  async function sentence(url: string, answer: (typeof ANSWERS)[number], language: string): Promise<unknown> {
    const response = await fetch(`${url}${answer.path}`, {
      headers: { [HEADER]: language, "content-type": "application/json" },
      ...(answer.body ? { method: "POST", body: JSON.stringify(answer.body) } : {}),
    });
    return ((await response.json()) as Record<string, unknown>)[answer.field];
  }

  it.each(ANSWERS)("is the request's for $name, also when both are asked for at once", async (answer) => {
    const { url } = await listen();
    expect(await sentence(url, answer, "zh-TW")).toBe(answer.zh);
    expect(await sentence(url, answer, "en-US")).toBe(answer.en);
    const languages = Array.from({ length: 12 }, (_, index) => (index % 2 === 0 ? "zh-TW" : "en-US"));
    const together = await Promise.all(languages.map((language) => sentence(url, answer, language)));
    expect(together).toEqual(languages.map((language) => (language === "zh-TW" ? answer.zh : answer.en)));
  });

  it.each([
    ["busy", 5, "資料庫暫時忙碌，請稍後再試", "The database is busy. Try again later."],
    [
      "full",
      13,
      "磁碟空間不足，這次寫入沒有保存；已保存的資料沒有變更。請釋放資料庫所在磁碟的空間後再試。",
      "The disk is full, so this write was not saved; data already saved is unchanged. Free up space on the disk that holds the database, then try again.",
    ],
  ])("is the request's when the database is %s", async (_state, errcode, zh, en) => {
    vi.spyOn(WorkIntelligenceStore.prototype, "getGraphPath").mockImplementation(() => {
      throw Object.assign(new Error("synthetic"), { code: "ERR_SQLITE_ERROR", errcode });
    });
    const { url } = await listen();
    const answer = { ...ANSWERS[0]!, field: "error" };
    expect(await sentence(url, answer, "zh-TW")).toBe(zh);
    expect(await sentence(url, answer, "en-US")).toBe(en);
  });

  it("reaches the folder dialog", async () => {
    const pickFolder = vi.fn(async () => ({ outcome: "folder_pick_cancelled" as const }));
    const { url } = await listen({ pickFolder });
    for (const language of ["en-US", "zh-TW"]) {
      await fetch(`${url}/api/system/pick-folder`, {
        method: "POST",
        headers: { [HEADER]: language, "content-type": "application/json" },
        body: "{}",
      });
    }
    expect(pickFolder.mock.calls).toEqual([["en-US"], ["zh-TW"]]);
  });
});
