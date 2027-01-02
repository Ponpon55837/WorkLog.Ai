import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startAppRefreshEvents } from "../../../apps/web/src/composables/useAppRefresh.js";
import { loadCatalog, locale, localeReady } from "../../../apps/web/src/i18n/index.js";
import { useDesktopLanguageStore } from "../../../apps/web/src/stores/desktop-language.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { EMPTY_REPORT_LISTS } from "../helpers/report-page.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const catalog = vi.hoisted(() => ({ offline: false }));
vi.mock("../../../apps/web/src/i18n/locales/en-US.json", async (original) => {
  if (catalog.offline) throw new Error("offline");
  return await original();
});

let harness: ReturnType<typeof createStoreHarness>;
let stop: () => void;
let respond: (request: StoreRequest) => unknown;

beforeEach(() => {
  vi.stubGlobal("navigator", { languages: ["zh-TW"] });
  harness = createStoreHarness((request) => respond(request));
  vi.stubGlobal(
    "EventSource",
    class {
      public addEventListener(): void {}
      public close(): void {}
    },
  );
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
  stop = startAppRefreshEvents();
});

afterEach(async () => {
  stop();
  // A store outlives its test and would ask again when the next one changes the language.
  useReportsStore().setReportsActive(false);
  locale.value = "zh-TW";
  await harness.cleanup();
});

const pageInfo = { page: 1, pageSize: 10, total: 0, totalPages: 1, from: 0, to: 0, hasPrevious: false, hasNext: false };

/** Answers the report in the language the request names, and every other read with an empty page. */
function reportIn({ url }: StoreRequest): unknown {
  return url.pathname === "/api/reports"
    ? {
        outcome: "report",
        ...EMPTY_REPORT_LISTS,
        range: { from: "2026-09-21", to: "2026-09-27" },
        periodSummary: url.searchParams.get("locale"),
      }
    : { items: [], pageInfo };
}

// Runs first: a catalog that has loaded once stays loaded.
it("keeps the report in the language on screen when the picked language's catalog cannot be fetched", async () => {
  catalog.offline = true;
  respond = reportIn;
  locale.value = "zh-TW";
  const store = useReportsStore();
  store.loadReport();
  await eventually(() => expect(store.report?.periodSummary).toBe("zh-TW"));

  locale.value = "en-US";
  await localeReady();
  await harness.invalidateAll();
  expect([locale.value, store.report?.periodSummary]).toEqual(["zh-TW", "zh-TW"]);
  catalog.offline = false;
});

it("asks for the report in the new language, shows the old one until it arrives, and reads nothing else again", async () => {
  await loadCatalog("en-US");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  respond = async (request) => {
    if (request.url.searchParams.get("locale") === "en-US") await gate;
    return reportIn(request);
  };
  const store = useReportsStore();
  store.loadReport();
  await eventually(() => expect(harness.count("/api/reports/summaries")).toBe(1));
  const before = harness.calls.length;

  locale.value = "en-US";
  await eventually(() => expect(harness.count("/api/reports")).toBe(2));
  expect(store.report?.periodSummary).toBe("zh-TW");
  release();
  await eventually(() => expect(store.report?.periodSummary).toBe("en-US"));
  expect(harness.calls.slice(before).map(({ url }) => url.pathname)).toEqual(["/api/reports"]);
});

it("keeps the picked language when the App reports its own late", async () => {
  await loadCatalog("en-US");
  let app = "zh-TW";
  respond = ({ url, body }) => {
    // The App applies a language after it has answered.
    if (url.pathname === "/api/desktop/language") setTimeout(() => (app = (body as { locale: string }).locale), 5);
    return { version: "1", desktop: { managed: true, language: { preference: app, locale: app } } };
  };
  const store = useDesktopLanguageStore();
  store.loadStatus();
  await eventually(() => expect(harness.count("/api/system/status")).toBe(1));
  await store.changeLocale("en-US");
  await eventually(() => expect(app).toBe("en"));
  await store.changeLocale("zh-TW");
  await eventually(() => expect(app).toBe("zh-TW"));
  await letPass(20, "a late answer of the first switch would have been applied");
  expect(locale.value).toBe("zh-TW");
});
