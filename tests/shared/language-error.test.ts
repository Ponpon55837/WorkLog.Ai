import { describe, expect, it } from "vitest";
import { describeError, inEachLanguage, LanguageError } from "../../packages/shared/src/language-error.js";

const TEXT = { "zh-TW": "找不到船。", "en-US": "No boat was found." };

describe("an error in each language", () => {
  it("keeps the zh-TW sentence as its message, which MCP answers and logs carry", () => {
    const cause = new Error("fog");
    const error = new LanguageError(TEXT, { cause });
    expect(error.message).toBe("找不到船。");
    expect(error.cause).toBe(cause);
    expect(String(error)).toBe("LanguageError: 找不到船。");
  });

  it("says the language it is asked in, however often it changes", () => {
    const error = new LanguageError(TEXT);
    expect([error.describe("en-US"), error.describe("zh-TW"), describeError(error, "en-US")]).toEqual([
      "No boat was found.",
      "找不到船。",
      "No boat was found.",
    ]);
  });

  it("says the same in both when it was given one sentence", () => {
    const error = new LanguageError("SQLITE_ERROR");
    expect([error.describe("zh-TW"), error.describe("en-US")]).toEqual(["SQLITE_ERROR", "SQLITE_ERROR"]);
  });

  it("hands its sentence whole to another error that says the same", () => {
    expect(new LanguageError(new LanguageError(TEXT).text).describe("en-US")).toBe("No boat was found.");
    expect(new LanguageError("SQLITE_ERROR").text).toBe("SQLITE_ERROR");
  });

  it("describes any other failure by its own message", () => {
    expect(describeError(new Error("fog"), "en-US")).toBe("fog");
    expect(describeError("fog", "zh-TW")).toBe("fog");
  });

  it("writes a sentence once for each language", () => {
    expect(inEachLanguage((language) => `<${language}>`)).toEqual({ "zh-TW": "<zh-TW>", "en-US": "<en-US>" });
  });
});
