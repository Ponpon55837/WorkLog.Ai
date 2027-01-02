import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { useReportsView } from "../../../apps/web/src/composables/useReportsView.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { useTodayStore } from "../../../apps/web/src/stores/today.js";
import { reportTabOptions } from "../../../apps/web/src/utils/labels.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { stubWindow } from "../helpers/fake-window.js";
import { eventually } from "../../helpers/eventually.js";

vi.mock("../../../apps/web/src/router", async () => {
  const { createTestRouter } = await import("../helpers/memory-router.js");
  return { router: createTestRouter() };
});

const { router } = await import("../../../apps/web/src/router.js");

let harness: ReturnType<typeof createStoreHarness>;
let unmount: (() => void) | undefined;

async function openView(address = "/reports") {
  await router.replace(address);
  const reports = useReportsStore();
  const load = vi.spyOn(reports, "loadReport").mockImplementation(() => undefined);
  const component = mountComposable(() => useReportsView(), router);
  unmount = component.unmount;
  return { view: component.result, reports, load };
}

const route = () => router.currentRoute.value;

beforeEach(() => {
  harness = createStoreHarness();
  stubWindow();
});

afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await harness.cleanup();
  vi.useRealTimers();
});

describe("useReportsView address", () => {
  it("opens the period, date and project the address names and loads once", async () => {
    const { view, load } = await openView("/reports?period=month&date=2030-02-10&project=p-1");
    expect([view.reportPeriod.value, view.reportDatePickerRange.value.from, view.reportProjectId.value]).toEqual([
      "month",
      "2030-02-10",
      "p-1",
    ]);
    expect(load).toHaveBeenCalledOnce();
    view.reportDatePickerRange.value = { from: "", to: "2030-03-01" };
    await nextTick();
    expect(view.reportDatePickerRange.value.from).toBe("2030-03-01");
  });

  it("fills a custom period that names no range with the last fourteen days", async () => {
    vi.setSystemTime(new Date("2030-03-15T12:00:00"));
    const { view, load } = await openView("/reports?period=custom&from=2030-01-01");
    expect(view.reportRange.value).toEqual({ from: "2030-03-02", to: "2030-03-15" });
    load.mockClear();
    view.reportRange.value = { from: "", to: "2030-03-15" };
    await nextTick();
    expect(view.reportRange.value.from).toBe("2030-03-02");
  });

  it("names a chapter in the address and closes it", async () => {
    const { view } = await openView("/reports/nothing");
    expect([view.tab.value, view.chapterOpen.value]).toEqual(["overview", true]);
    view.tab.value = "risks";
    await eventually(() => expect(route().params.tab).toBe("risks"));
    expect(view.tab.value).toBe("risks");
    view.closeChapter();
    await eventually(() => expect(view.chapterOpen.value).toBe(false));
  });

  it("opens a day of the overview and another stretch of the same kind of period", async () => {
    const { view } = await openView("/reports/trend?project=p-1&from=2030-01-01");
    view.openDay("2030-02-03");
    await eventually(() => expect(route().query).toEqual({ project: "p-1", period: "day", date: "2030-02-03" }));
    expect(route().params.tab).toBe("overview");
    view.reportPeriod.value = "week";
    await eventually(() => expect(route().query.period).toBeUndefined());
    view.openRange({ from: "2030-04-01", to: "2030-04-07" });
    await eventually(() => expect(route().query.date).toBe("2030-04-01"));
    view.reportPeriod.value = "custom";
    await eventually(() => expect(route().query.period).toBe("custom"));
    view.openRange({ from: "2030-05-01", to: "2030-05-09" });
    await eventually(() => expect(route().query).toMatchObject({ from: "2030-05-01", to: "2030-05-09" }));
  });

  it("drops the named version when the reader turns to another period, not when both change", async () => {
    const { view, reports } = await openView("/reports?report=v-1");
    view.shiftPeriod(-1);
    await nextTick();
    expect(reports.linkedSummaryId).toBe("");
    reports.linkedSummaryId = "v-2";
    reports.reportProjectId = "p-2";
    await nextTick();
    expect(reports.linkedSummaryId).toBe("v-2");
  });
});

describe("useReportsView reading", () => {
  it("blocks the next period for a custom range and for the current one", async () => {
    const { view, reports } = await openView();
    const today = useTodayStore().today;
    vi.spyOn(reports, "report", "get").mockReturnValue(null);
    expect(view.nextPeriodBlocked.value).toBe(false);
    view.reportPeriod.value = "custom";
    expect(view.nextPeriodBlocked.value).toBe(true);
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("offers every chapter and period", async () => {
    const { view } = await openView();
    expect(view.tabs.value.map((item) => item.value)).toEqual(reportTabOptions.map((option) => option.id));
    expect(view.tabs.value.every((item) => item.hint && item.icon)).toBe(true);
    expect(view.periodOptions.map((item) => item.value)).toEqual(["day", "week", "month", "quarter", "year", "custom"]);
    expect([view.kicker.value, view.rangeText.value]).toEqual(["", ""]);
  });

  it("opens a Session from a list, from a source and at an attachment", async () => {
    const { view } = await openView();
    const open = vi.spyOn(useSessionsStore(), "openSessionDetail");
    // The composable took the action when it was created, so the view is opened again over the spy.
    unmount!();
    const again = mountComposable(() => useReportsView(), router);
    unmount = again.unmount;
    open.mockResolvedValue("shown");
    again.result.openSession({ id: "s-1" } as never, [{ id: "s-1" }, { id: "s-2" }] as never);
    await again.result.openReportSession("s-3");
    await again.result.openReportEvidence({ sessionId: "s-4", evidenceId: "e-1" } as never);
    await again.result.openReportEvidence({ sessionId: "s-5" } as never);
    expect(open.mock.calls[0]).toEqual(["s-1", { origin: { kind: "list", ids: ["s-1", "s-2"] } }]);
    expect(open.mock.calls[1]![0]).toBe("s-3");
    expect(open.mock.calls[2]![1]).toMatchObject({ evidenceId: "e-1" });
    expect(open.mock.calls[3]![1]).not.toHaveProperty("evidenceId");
    expect(view).toBeDefined();
  });

  it("starts the raw records at their first rows each time the page opens", async () => {
    const reports = useReportsStore();
    reports.reportSessionRows = 200;
    await openView();
    expect(reports.reportSessionRows).toBe(50);
  });

  it("waits for typing to stop before it filters the evidence, and stops with the page", async () => {
    vi.useFakeTimers();
    const reports = useReportsStore();
    const apply = vi.spyOn(reports, "applyEvidenceQuery").mockImplementation(() => undefined);
    const active = vi.spyOn(reports, "setReportsActive");
    const { view } = await openView();
    view.reportEvidenceQuery.value = "po";
    await nextTick();
    view.reportEvidenceQuery.value = "port";
    await nextTick();
    vi.advanceTimersByTime(300);
    expect(apply).toHaveBeenCalledTimes(1);
    view.reportEvidenceQuery.value = "ports";
    await nextTick();
    unmount!();
    unmount = undefined;
    vi.advanceTimersByTime(300);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(active).toHaveBeenLastCalledWith(false);
  });
});
