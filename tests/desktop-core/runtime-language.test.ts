import { describe, expect, it } from "vitest";
import { RUNTIME_TEXT } from "../../packages/desktop-core/src/runtime/runtime-text.js";
import { runtimeTranscript } from "./runtime-language-scenarios.js";
import { IS_WINDOWS } from "./runtime-helpers.js";

const HAN = /\p{Script=Han}/u;

/** The temporary directory names hold Han characters on purpose; they are paths, not the program's text. */
const withoutPaths = (text: string): string => text.replace(/<root>[^\s"；;,]*/g, "<root>");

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
});
