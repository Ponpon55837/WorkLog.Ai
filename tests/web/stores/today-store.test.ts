import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTodayStore } from "../../../apps/web/src/stores/today.js";

function eventTarget() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener: (type: string, listener: () => void) =>
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: () => void) => listeners.get(type)?.delete(listener),
    emit: (type: string) => listeners.get(type)?.forEach((listener) => listener()),
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

let page: ReturnType<typeof eventTarget>;
let tab: ReturnType<typeof eventTarget>;

beforeEach(() => {
  page = eventTarget();
  tab = eventTarget();
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", tab);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 30, 23, 55));
  setActivePinia(createPinia());
});

afterEach(() => {
  setActivePinia(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useTodayStore", () => {
  it("moves to the next day at every local midnight", () => {
    const store = useTodayStore();
    expect(store.today).toBe("2026-11-30");

    vi.advanceTimersByTime(15 * 60_000);
    expect(store.today).toBe("2026-12-01");
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(store.today).toBe("2026-12-02");
  });

  it.each([
    ["the window takes focus", () => page.emit("focus")],
    ["the tab is shown again", () => tab.emit("visibilitychange")],
  ])("reads the clock again when %s", (_name, wake) => {
    const store = useTodayStore();
    vi.setSystemTime(new Date(2026, 11, 3, 8, 0));
    expect(store.today).toBe("2026-11-30");

    wake();
    expect(store.today).toBe("2026-12-03");
  });

  it("leaves no timer and no listener once disposed", () => {
    const store = useTodayStore();
    expect(vi.getTimerCount()).toBe(1);
    expect(page.count() + tab.count()).toBe(2);

    store.$dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(page.count() + tab.count()).toBe(0);
  });
});
