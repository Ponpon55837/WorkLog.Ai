/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_DISPLAY_STATE_LABELS } from "../../packages/desktop-core/src/agents/status.js";
import { RUNTIME_TEXT } from "../../packages/desktop-core/src/runtime/runtime-text.js";
import { displayLanguageOf } from "../../apps/desktop/src/main/language.js";
import { createRuntimeProvisioner } from "../../apps/desktop/src/main/runtime-provision.js";
import { runtimeTranscript } from "./runtime-language-scenarios.js";
import { IS_WINDOWS } from "./runtime-helpers.js";

const ensured = vi.hoisted(() => vi.fn());

vi.mock("../../packages/desktop-core/dist/index.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureBundledRuntime: ensured,
  collectOldRuntimes: async () => ({ removed: [], deferred: [], failed: [] }),
}));

const HAN = /\p{Script=Han}/u;

/** The temporary directory names hold Han characters on purpose; they are paths, not the program's text. */
const withoutPaths = (text: string): string => text.replace(/<root>[^\s"；;,]*/g, "<root>");

afterEach(() => vi.unstubAllGlobals());

// The transcript changes modes and makes symbolic links the way POSIX does.
describe.skipIf(IS_WINDOWS)("runtime text by language", () => {
  it("writes zh-TW exactly as before", async () => {
    await expect(await runtimeTranscript("zh-TW")).toMatchFileSnapshot("__golden__/runtime-language-zh-TW.txt");
  }, 120_000);

  it("writes no Chinese in en-US", async () => {
    const lines = withoutPaths(await runtimeTranscript("en-US")).split("\n");
    expect(lines.filter((line) => HAN.test(line))).toEqual([]);
  }, 120_000);
});

describe("runtime text catalog", () => {
  const render = (language: "zh-TW" | "en-US"): string[] =>
    Object.entries(RUNTIME_TEXT).map(([key, entry]) => {
      const text = entry[language] as (...params: unknown[]) => string;
      return `${key}: ${text(["A", "B"], "B")}`;
    });

  it("has every entry in both languages, without Chinese in en-US", async () => {
    expect(render("en-US").filter((line) => HAN.test(line))).toEqual([]);
    await expect(`${render("zh-TW").join("\n")}\n`).toMatchFileSnapshot(
      "__golden__/runtime-language-zh-TW-catalog.txt",
    );
  });

  it("names every Agent state in both languages", () => {
    for (const label of Object.values(AGENT_DISPLAY_STATE_LABELS)) {
      expect(label["zh-TW"]).toMatch(HAN);
      expect(label["en-US"]).not.toMatch(HAN);
    }
  });
});

describe("the App's language reaches the runtime it installs", () => {
  it.each([
    ["en", "en-US"],
    ["zh-TW", "zh-TW"],
  ] as const)("passes %s as %s", async (locale, language) => {
    vi.stubGlobal("__WI_BUNDLED_RUNTIME_SHA256__", "0".repeat(64));
    ensured.mockResolvedValue({ status: "installed", runtimeId: "rt-1", elapsedMs: 1, aclReads: 0 });
    const provisioner = createRuntimeProvisioner({
      packaged: true,
      paths: { runtimeRoot: "/r" },
      resourcesPath: "/res",
      log: () => undefined,
      language: () => displayLanguageOf(locale),
    });

    await provisioner.prepare(false);

    expect(ensured.mock.lastCall?.[2]).toMatchObject({ language });
  });
});
