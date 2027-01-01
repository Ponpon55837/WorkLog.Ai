import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { useDesktopLanguageStore } from "../../../apps/web/src/stores/desktop-language.js";
import { usePreferencesStore } from "../../../apps/web/src/stores/preferences.js";
import { useSystemStatusStore } from "../../../apps/web/src/stores/system-status.js";
import { eventually } from "../../helpers/eventually.js";

let harness: ReturnType<typeof createStoreHarness>;
const storage = new Map<string, string>();

beforeAll(() => loadCatalog("en-US"));

beforeEach(() => {
  storage.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});

afterEach(async () => {
  locale.value = "zh-TW";
  await harness.cleanup();
  vi.unstubAllGlobals();
});

function languageCalls(): number {
  return harness.count("/api/desktop/language", "POST");
}

describe("desktop language store", () => {
  it("adopts the App's language without writing it back", async () => {
    harness = createStoreHarness(({ url }) =>
      url.pathname === "/api/system/status"
        ? { version: "1.0.0", desktop: { managed: true, language: { preference: "en", locale: "en" } } }
        : {},
    );
    const preferences = usePreferencesStore();
    preferences.locale = "zh-TW";
    const store = useDesktopLanguageStore();
    await Promise.resolve();
    expect(harness.count("/api/system/status")).toBe(0);
    store.loadStatus();
    await eventually(() => expect(preferences.locale).toBe("en-US"));
    expect(languageCalls()).toBe(0);
  });

  it("tells the App about a user pick only when it manages the backend", async () => {
    harness = createStoreHarness(({ url }) =>
      url.pathname === "/api/system/status"
        ? { version: "1.0.0", desktop: { managed: true, language: { preference: "zh-TW", locale: "zh-TW" } } }
        : { ok: true },
    );
    const preferences = usePreferencesStore();
    const store = useDesktopLanguageStore();
    store.loadStatus();
    await eventually(() => expect(harness.count("/api/system/status")).toBe(1));
    await eventually(() => expect(preferences.locale).toBe("zh-TW"));
    await store.changeLocale("en-US");
    expect(preferences.locale).toBe("en-US");
    expect(harness.calls.find(({ url }) => url.pathname === "/api/desktop/language")).toMatchObject({
      method: "POST",
      body: { locale: "en" },
    });
  });

  it("keeps the local change and stays quiet when the write fails or there is no App", async () => {
    harness = createStoreHarness(({ url }) =>
      url.pathname === "/api/system/status" ? { version: "1.0.0" } : { ok: true },
    );
    const preferences = usePreferencesStore();
    const store = useDesktopLanguageStore();
    store.loadStatus();
    await eventually(() => expect(harness.count("/api/system/status")).toBe(1));
    await store.changeLocale("en-US");
    expect(preferences.locale).toBe("en-US");
    expect(languageCalls()).toBe(0);
  });

  it("adopts the language with the System status page's refresh after its own read failed", async () => {
    harness = createStoreHarness(() => jsonResponse({ code: "service_unavailable" }, 503));
    const preferences = usePreferencesStore();
    preferences.locale = "zh-TW";
    useDesktopLanguageStore().loadStatus();
    const page = useSystemStatusStore();
    page.setSystemStatusActive(true);
    await eventually(() => expect(page.systemStatusError).toBeTruthy());
    expect(harness.count("/api/system/status")).toBe(1);

    harness.setResponder(() => ({
      version: "1.0.0",
      desktop: { managed: true, language: { preference: "en", locale: "en" } },
    }));
    await page.refreshSystemStatus();
    expect(page.systemStatusError).toBe("");
    await eventually(() => expect(preferences.locale).toBe("en-US"));
    expect(harness.count("/api/system/status")).toBe(2);
  });

  it("asks again when the System status page is shown long after the first read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      harness = createStoreHarness(() => ({ version: "1.0.0" }));
      useDesktopLanguageStore().loadStatus();
      const page = useSystemStatusStore();
      await eventually(() => expect(page.systemStatus).not.toBeNull());
      vi.setSystemTime(Date.now() + 60_000);

      page.setSystemStatusActive(true);

      await eventually(() => expect(harness.count("/api/system/status")).toBe(2));
    } finally {
      vi.useRealTimers();
    }
  });

  describe.each(["still in flight", "already answered"] as const)("with its first read %s", (timing) => {
    it("shares it with the System status page, and survives that page being left", async () => {
      const answers: Array<() => void> = [];
      harness = createStoreHarness(
        () =>
          new Promise((resolve) =>
            answers.push(() =>
              resolve({ version: "1.0.0", desktop: { managed: true, language: { preference: "en", locale: "en" } } }),
            ),
          ),
      );
      const preferences = usePreferencesStore();
      preferences.locale = "zh-TW";
      useDesktopLanguageStore().loadStatus();
      const page = useSystemStatusStore();
      await eventually(() => expect(harness.count("/api/system/status")).toBe(1));
      if (timing === "already answered") {
        answers[0]!();
        await eventually(() => expect(preferences.locale).toBe("en-US"));
      }

      page.setSystemStatusActive(true);
      page.setSystemStatusActive(false);
      expect(harness.calls[0]!.signal?.aborted).toBe(false);
      answers[0]!();
      await eventually(() => expect(preferences.locale).toBe("en-US"));
      expect(page.systemStatus?.version).toBe("1.0.0");
      expect(harness.count("/api/system/status")).toBe(1);
    });
  });
});
