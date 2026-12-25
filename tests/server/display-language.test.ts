import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler, type ApiHandlerOptions } from "../../apps/server/src/server.js";
import { writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";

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
});
