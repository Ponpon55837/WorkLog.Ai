import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import {
  dateQuery,
  enumQuery,
  pageQuery,
  stringQuery,
  useRouteQuery,
} from "../../../apps/web/src/composables/useRouteQuery.js";
import { useSessionAddress } from "../../../apps/web/src/composables/useSessionAddress.js";
import { useListReload } from "../../../apps/web/src/composables/useListReload.js";
import { useNavigationProgress } from "../../../apps/web/src/composables/useNavigationProgress.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { openSession, sessionDetailResponder } from "../helpers/open-session.js";
import { stubWindow } from "../helpers/fake-window.js";
import { nextTask } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

vi.mock("../../../apps/web/src/router", async () => {
  const { createTestRouter } = await import("../helpers/memory-router.js");
  return { router: createTestRouter() };
});
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const { router } = await import("../../../apps/web/src/router.js");

let harness: ReturnType<typeof createStoreHarness>;
const mounted: Array<() => void> = [];

function mount<T>(run: () => T): T {
  const component = mountComposable(run, router);
  mounted.push(component.unmount);
  return component.result;
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await nextTick();
  await nextTask();
};

beforeEach(async () => {
  harness = createStoreHarness((request) => {
    if (request.url.pathname === "/api/sessions/gone") return jsonResponse({ error: "gone" }, 404);
    if (request.url.pathname === "/api/sessions/broken") return jsonResponse({ error: "broken" }, 500);
    return sessionDetailResponder(request);
  });
  stubWindow();
  await router.replace("/sessions");
});

afterEach(async () => {
  for (const unmount of mounted.splice(0)) unmount();
  await harness.cleanup();
});

describe("useRouteQuery", () => {
  it("takes the address over the state, writes changes back and follows Back", async () => {
    await router.replace("/reports?page=3");
    const page = ref(1);
    mount(() => useRouteQuery("page", page, pageQuery()));
    expect(page.value).toBe(3);
    page.value = 4;
    await settle();
    expect(router.currentRoute.value.query).toEqual({ page: "4" });
    await router.replace("/reports?page=2");
    await settle();
    expect(page.value).toBe(2);
  });

  it("leaves a default out of the address and gathers the writes of one tick into one navigation", async () => {
    await router.replace("/reports");
    const period = ref<"week" | "month">("month");
    const text = ref("x");
    mount(() => {
      useRouteQuery("period", period, enumQuery(["week", "month"] as const, "week"));
      useRouteQuery("q", text, stringQuery());
    });
    expect([period.value, text.value]).toEqual(["week", ""]);
    const replace = vi.spyOn(router, "replace");
    period.value = "month";
    text.value = "port";
    await settle();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.query).toEqual({ period: "month", q: "port" });
    period.value = "week";
    await settle();
    expect(router.currentRoute.value.query).toEqual({ q: "port" });
    replace.mockRestore();
  });

  it.each(["0", "-2", "2x", ""])("reads page %j as the first page", async (raw) => {
    await router.replace(`/reports?page=${raw}`);
    const page = ref(9);
    mount(() => useRouteQuery("page", page, pageQuery()));
    expect(page.value).toBe(1);
  });

  it.each([
    ["?from=abc", "", ""],
    ["?from=2026-02-31&to=2026-13-01", "", ""],
    ["?from=&to=", "", ""],
    ["?to=2026-03-18", "", "2026-03-18"],
    ["?from=2026-02-28&to=2026-03-18T00:00", "2026-02-28", ""],
  ])("reads the dates of %s, and a day that does not exist as none", async (search, from, to) => {
    await router.replace(`/reports${search}`);
    const dateFrom = ref("2025-01-01");
    const dateTo = ref("2025-01-01");
    mount(() => {
      useRouteQuery("from", dateFrom, dateQuery());
      useRouteQuery("to", dateTo, dateQuery());
    });
    expect([dateFrom.value, dateTo.value]).toEqual([from, to]);

    await router.replace("/reports?from=2025-05-05&to=2025-05-05");
    await settle();
    await router.replace(`/reports${search}`);
    await settle();
    expect([dateFrom.value, dateTo.value]).toEqual([from, to]);
  });

  it("does not take the address of another page", async () => {
    await router.replace("/reports?q=a");
    const text = ref("");
    mount(() => useRouteQuery("q", text, stringQuery()));
    await router.replace("/projects?q=b");
    await settle();
    expect(text.value).toBe("a");
  });
});

describe("useSessionAddress", () => {
  it("opens the Session an address names, then keeps the address and the selection together", async () => {
    await router.replace("/sessions?session=s1&evidence=e1");
    mount(useSessionAddress);
    const sessions = useSessionsStore();
    await eventually(() => expect(sessions.selectedDetail?.session.id).toBe("s1"));
    expect(sessions.evidenceFocus?.evidenceId).toBe("e1");
    await openSession("s2");
    await eventually(() => expect(router.currentRoute.value.query).toEqual({ session: "s2" }));
    await router.replace("/sessions");
    await eventually(() => expect(sessions.selectedDetail).toBeNull());
  });

  it("does not write a previewed Session into the address", async () => {
    mount(useSessionAddress);
    await useSessionsStore().openSessionDetail("s3", { preview: true, origin: { kind: "list", ids: ["s3"] } });
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
  });

  it.each([
    ["gone", "session.sessionNotFound"],
    ["broken", "session.couldNotLoadSessionDetails"],
  ] as const)("says why a %s address cannot open, and drops it", async (id, message) => {
    await router.replace(`/sessions?session=${id}`);
    mount(useSessionAddress);
    await eventually(() => expect(useSessionsStore().refusal).toBe(t(message)));
    await eventually(() => expect(router.currentRoute.value.query).toEqual({}));
    await router.replace("/reports");
    await eventually(() => expect(useSessionsStore().refusal).toBe(""));
  });

  it("goes back to the Session still shown when the next address cannot open", async () => {
    mount(useSessionAddress);
    await openSession("s1");
    await eventually(() => expect(router.currentRoute.value.query).toEqual({ session: "s1" }));
    await router.replace("/sessions?session=gone");
    await eventually(() => expect(router.currentRoute.value.query).toEqual({ session: "s1" }));
    expect(useSessionsStore().refusal).toBe("");
  });
});

describe("useListReload", () => {
  function setup() {
    const rows = ref(50);
    const filter = ref("a");
    const search = ref("");
    const load = vi.fn();
    const { reloadNow } = mount(() => useListReload({ load, rows, filters: [filter], search, debounceMs: 100 }));
    return { rows, filter, search, load, reloadNow };
  }

  afterEach(() => vi.useRealTimers());

  it("reloads once for each filter change, and not for a longer list, which reads itself", async () => {
    const { rows, filter, load } = setup();
    rows.value = 100;
    await nextTick();
    expect(load).not.toHaveBeenCalled();
    filter.value = "b";
    await nextTick();
    filter.value = "c";
    await nextTick();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("applies a search at once, and keeps the length, when both arrive together", async () => {
    const { rows, search, load } = setup();
    // Applying a search starts the list over, as the store does.
    load.mockImplementation(() => (rows.value = 50));
    search.value = "b";
    rows.value = 150;
    await nextTick();
    expect(load).toHaveBeenCalledTimes(1);
    expect(rows.value).toBe(150);
  });

  it("waits for typing to stop before a search reloads, and drops the wait on a new one or unmount", async () => {
    vi.useFakeTimers();
    const { search, load, reloadNow } = setup();
    search.value = "a";
    await nextTick();
    vi.advanceTimersByTime(99);
    search.value = "ab";
    await nextTick();
    vi.advanceTimersByTime(99);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(load).toHaveBeenCalledTimes(1);
    search.value = "abc";
    await nextTick();
    reloadNow();
    vi.advanceTimersByTime(200);
    expect(load).toHaveBeenCalledTimes(2);
    search.value = "abcd";
    await nextTick();
    for (const unmount of mounted.splice(0)) unmount();
    vi.advanceTimersByTime(200);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("useNavigationProgress", () => {
  it("shows while another page is on its way, not for a query change", async () => {
    const navigating = mount(useNavigationProgress);
    const seen: boolean[] = [];
    const stop = router.beforeResolve(() => {
      seen.push(navigating.value);
    });
    await router.replace("/sessions?q=1");
    await router.replace("/reports");
    stop();
    expect(seen).toEqual([false, true]);
    expect(navigating.value).toBe(false);
  });

  it("stops showing when the navigation fails", async () => {
    const navigating = mount(useNavigationProgress);
    const stop = router.beforeResolve(() => {
      throw new Error("chunk failed");
    });
    await expect(router.replace("/reports")).rejects.toThrow("chunk failed");
    stop();
    expect(navigating.value).toBe(false);
  });

  it("stops following the router once unmounted", async () => {
    const navigating = mount(useNavigationProgress);
    for (const unmount of mounted.splice(0)) unmount();
    const stop = router.beforeResolve(() => {
      expect(navigating.value).toBe(false);
    });
    await router.replace("/reports");
    stop();
  });
});
