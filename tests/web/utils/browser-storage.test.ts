import { afterEach, expect, it, vi } from "vitest";
import { browserStorage, readStored, removeStored, writeStored } from "../../../apps/web/src/utils/browser-storage.js";

afterEach(() => vi.unstubAllGlobals());

it("keeps, reads and forgets a preference", () => {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  vi.stubGlobal("window", { localStorage });
  expect(browserStorage()).toBe(localStorage);
  expect(readStored("width")).toBeNull();
  writeStored("width", "480");
  expect(readStored("width")).toBe("480");
  removeStored("width");
  expect(readStored("width")).toBeNull();
});

it("goes on without a storage the browser refuses to give", () => {
  vi.stubGlobal("window", {
    get localStorage(): Storage {
      throw new Error("blocked");
    },
  });
  expect(browserStorage()).toBeUndefined();
  expect(readStored("width")).toBeNull();
  expect(() => writeStored("width", "480")).not.toThrow();
  expect(() => removeStored("width")).not.toThrow();
});
