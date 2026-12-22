import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_ELECTRON_VERSION } from "../../scripts/desktop-runtime-spike/common.mjs";

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("the Electron version", () => {
  it("is one version: the runtime spike measures the Electron the desktop App ships", () => {
    const desktop = JSON.parse(read("apps/desktop/package.json")) as { devDependencies: Record<string, string> };
    expect(DEFAULT_ELECTRON_VERSION).toBe(desktop.devDependencies.electron);
  });
});
