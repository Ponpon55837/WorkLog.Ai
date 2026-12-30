import { describe, expect, it } from "vitest";
import { BOUNDED_MESSAGE_UNITS, boundedMessage, boundedText, listedIds } from "../../packages/core/src/index.js";

// #659 R L-3: `boundedText` is the one door for a caller's string into an error message. Its output is at most 65 units
// and holds only characters of a known serialized size, so its size in bytes is at most s·64 + 3, with s = 3 as one JSON
// string (REST, MCP structuredContent) and s = 4 inside the JSON text of an MCP content item.
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const oneLayer = (text: string) => bytes(JSON.stringify(text)) - 2;
const twoLayers = (text: string) => bytes(JSON.stringify(JSON.stringify(text))) - 6;
const LEFT_OVER = "\uFFFD";
// UTF-8 turns an unpaired surrogate into U+FFFD, so a well-formed text survives the round trip unchanged.
const wellFormed = (text: string) => Buffer.from(text, "utf8").toString("utf8") === text;

describe("boundedText", () => {
  it("measures at most s·64 + 3 bytes for every UTF-16 unit, and the bound is reached (65,536 units)", () => {
    let ill = 0;
    let replaced = 0;
    let worstOne = 0;
    let worstTwo = 0;
    for (let unit = 0; unit < 0x10000; unit += 1) {
      const character = String.fromCharCode(unit);
      const out = boundedText(character.repeat(70));
      if (!wellFormed(out)) ill += 1;
      expect(out.length).toBe(65);
      if (out[0] !== character) replaced += 1;
      worstOne = Math.max(worstOne, oneLayer(out));
      worstTwo = Math.max(worstTwo, twoLayers(out));
    }
    expect(ill).toBe(0);
    // 65 control characters (U+0000–001F, 007F–009F) and 2,048 surrogates are replaced; nothing else is.
    expect(replaced).toBe(65 + 2_048);
    expect(worstOne).toBeLessThanOrEqual(3 * 64 + 3);
    expect(worstTwo).toBeLessThanOrEqual(4 * 64 + 3);
    // Not vacuous: a quote or backslash reaches the two-layer bound, a BMP character the one-layer bound.
    expect(worstOne).toBe(3 * 64 + 3);
    expect(worstTwo).toBe(4 * 64 + 3);
  });

  it("cuts first and replaces after: a surrogate pair cut in the middle becomes U+FFFD, a whole pair stays", () => {
    expect(boundedText(`${"a".repeat(63)}😀tail`)).toBe(`${"a".repeat(63)}${LEFT_OVER}…`);
    expect(boundedText(`${"a".repeat(62)}😀tail`)).toBe(`${"a".repeat(62)}😀…`);
    expect(boundedText("😀".repeat(40))).toBe(`${"😀".repeat(32)}…`);
  });

  it("replaces control characters, DEL, C1 and unpaired surrogates, and keeps U+2028, U+FFFE and U+FFFF", () => {
    expect(boundedText("a\u0000b\nc\td\u001b[31m")).toBe(`a${LEFT_OVER}b${LEFT_OVER}c${LEFT_OVER}d${LEFT_OVER}[31m`);
    expect(boundedText("\u007f\u0085\u009b")).toBe(LEFT_OVER.repeat(3));
    expect(boundedText("\ud83d")).toBe(LEFT_OVER);
    expect(boundedText("\ude00abc")).toBe(`${LEFT_OVER}abc`);
    expect(boundedText("\ude00\ud83d")).toBe(LEFT_OVER.repeat(2));
    expect(boundedText("\u2028\ufffe\uffff")).toBe("\u2028\ufffe\uffff");
  });

  it("leaves up to 64 units alone, marks a longer text with one …, and changes nothing when applied twice", () => {
    expect(boundedText("")).toBe("");
    expect(boundedText("changedFiles")).toBe("changedFiles");
    expect(boundedText("x".repeat(64))).toBe("x".repeat(64));
    expect(boundedText("x".repeat(65))).toBe(`${"x".repeat(64)}…`);
    for (const text of ["x".repeat(100_000), "\u0001".repeat(70), `${"a".repeat(63)}😀`, "中".repeat(70)]) {
      expect(boundedText(boundedText(text))).toBe(boundedText(text));
    }
  });

  it("gives the same output for the first 64 units whatever follows (65 and 2,000,000 units)", () => {
    expect(boundedText("\u0001".repeat(2_000_000))).toBe(boundedText("\u0001".repeat(65)));
  });
});

describe("boundedMessage", () => {
  const LIMIT = BOUNDED_MESSAGE_UNITS;

  it("leaves a message of at most 8,192 units alone, and cuts a longer one to 8,191 units and …", () => {
    expect(LIMIT).toBe(8_192);
    expect(boundedMessage("")).toBe("");
    expect(boundedMessage("x".repeat(LIMIT))).toBe("x".repeat(LIMIT));
    expect(boundedMessage("x".repeat(LIMIT + 1))).toBe(`${"x".repeat(LIMIT - 1)}…`);
    expect(boundedMessage("x".repeat(2_000_000))).toHaveLength(LIMIT);
  });

  it("changes nothing when applied twice, so a rebuilt error may pass it again", () => {
    for (const text of [
      "x".repeat(100_000),
      `a\n\u0001${"b".repeat(LIMIT)}`,
      `${"a".repeat(LIMIT - 2)}😀tail`,
      "\ud83d",
    ]) {
      expect(boundedMessage(boundedMessage(text))).toBe(boundedMessage(text));
    }
  });

  it("keeps newlines and replaces every other control character and lone surrogate", () => {
    expect(boundedMessage("a\nb\tc\u0000d\u001be\u0085")).toBe(
      `a\nb${LEFT_OVER}c${LEFT_OVER}d${LEFT_OVER}e${LEFT_OVER}`,
    );
    expect(boundedMessage("\ud83d")).toBe(LEFT_OVER);
    expect(boundedMessage("\ude00\ud83d")).toBe(LEFT_OVER.repeat(2));
  });

  it("replaces a surrogate pair the cut splits (at units 8,190 and 8,191) and keeps a pair it spares", () => {
    const split = boundedMessage(`${"a".repeat(LIMIT - 2)}😀tail`);
    expect(split).toBe(`${"a".repeat(LIMIT - 2)}${LEFT_OVER}…`);
    expect(wellFormed(split)).toBe(true);
    expect(boundedMessage(`${"a".repeat(LIMIT - 3)}😀tail`)).toBe(`${"a".repeat(LIMIT - 3)}😀…`);
  });
});

describe("listedIds", () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);

  it.each([
    { language: undefined, separator: "、", total: "…（共 21 個）" },
    { language: "zh-TW" as const, separator: "、", total: "…（共 21 個）" },
    { language: "en-US" as const, separator: ", ", total: "… (21 in all)" },
  ])(
    "names at most twenty ids, and says how many there are when it leaves some out ($language)",
    ({ language, separator, total }) => {
      expect(listedIds([], language)).toBe("");
      expect(listedIds(ids(20), language)).toBe(ids(20).join(separator));
      expect(listedIds(ids(21), language)).toBe(`${ids(20).join(separator)}${total}`);
    },
  );

  it("bounds each id", () => {
    expect(listedIds(["x".repeat(500), "p"])).toBe(`${boundedText("x".repeat(500))}、p`);
  });
});
