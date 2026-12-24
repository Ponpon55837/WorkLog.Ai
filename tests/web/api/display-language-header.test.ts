import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../../apps/web/src/api/client.js";
import { locale, localeReady } from "../../../apps/web/src/i18n/index.js";

// The English catalog fails to load in this file, so the screen stays in 繁體中文 while the choice is English.
vi.mock("../../../apps/web/src/i18n/locales/en-US.json", () => {
  throw new Error("offline");
});

const sent: Array<string | undefined> = [];

function stubFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push((init?.headers as Record<string, string> | undefined)?.["x-work-intelligence-locale"]);
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    }),
  );
}

afterEach(async () => {
  sent.length = 0;
  vi.unstubAllGlobals();
  locale.value = "zh-TW";
  await localeReady();
});

describe("the language header", () => {
  it("is left out until a language has been chosen", async () => {
    stubFetch();
    await new ApiClient().request("/api/health");
    expect(sent).toEqual([undefined]);
  });

  it("is on every request: a read, a write without a body and a download", async () => {
    stubFetch();
    locale.value = "zh-TW";
    const client = new ApiClient();
    await client.request("/api/health");
    await client.send("/api/agent-reads", "POST", {});
    await client.download("/api/export", {}, "failed");
    expect(sent).toEqual(["zh-TW", "zh-TW", "zh-TW"]);
  });

  it("names the chosen language, not the one on screen, when the catalog could not load", async () => {
    stubFetch();
    locale.value = "en-US";
    await localeReady();
    expect(locale.value).toBe("zh-TW");
    await new ApiClient().request("/api/health");
    expect(sent).toEqual(["en-US"]);
  });
});
