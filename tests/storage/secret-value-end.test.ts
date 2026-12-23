import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { maskedRanges, redactText, redactValue } from "../../packages/storage/src/secret-redaction.js";
import { BASELINE_CASES_PER_SEED, BASELINE_SEEDS, valueEndCases } from "./fixtures/value-end-corpus.js";

// Fictional values, built at run time.
const BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const END = "-----END " + "PRIVATE KEY-----";
const PRIVATE_KEY = `${BEGIN}\nabcdefgh\n${END}`;
const VALUE = ["Zx9", "Kq7Lm2", "Pv4Rt"].join("");
const JWT = ["eyJ" + "a1".repeat(6), "b2".repeat(6), "c3".repeat(6)].join(".");

/** Per seed: the covered ranges of each case (`start-end`, space apart), the cases apart by `;`. */
const baseline: Record<string, string> = JSON.parse(
  readFileSync(new URL("./fixtures/value-end-baseline.json", import.meta.url), "utf8"),
);

function covered(length: number, ranges: ReadonlyArray<{ start: number; end: number }>): Uint8Array {
  const marks = new Uint8Array(length);
  for (const { start, end } of ranges) marks.fill(1, start, end);
  return marks;
}

describe("a value followed by a masked secret", () => {
  it.each(["password:\n", "token:\n", "secret=\n  ", "api_key:\r\n"])("is masked after %j", (key) => {
    const result = redactText(`${key}${VALUE}${PRIVATE_KEY}`);
    expect(result.value).not.toContain(VALUE);
    expect(result.value).toContain("[REDACTED:private_key]");
  });

  it("is masked in a list whose later item closes the secret", () => {
    const sent = { nextSteps: [`password:\n${VALUE}${BEGIN}`, "abcdefgh", `${END} done`] };
    const result = redactValue(sent);
    expect(result.value.nextSteps.join("\n")).not.toContain(VALUE);
    expect(result.value.nextSteps.at(-1)).toContain("done");
  });

  it("leaves nothing of a short tail behind on the key's own line", () => {
    const result = redactText(`token: ${VALUE}${PRIVATE_KEY}Qz7`);
    expect(result.value).not.toContain("Qz7");
    expect(result.value).not.toContain(VALUE);
  });

  it("keeps what the key-name scanner masks when the value holds another key", () => {
    const tail = "Npt9FXS1fJ8avsvXUq";
    const result = redactText(`secret=\n  =password=${JWT},${tail}`);
    expect(result.value).toBe("secret=\n  =password=[REDACTED:environment_secret]");
  });
});

describe("a value of a fixed length", () => {
  const FORTY = "Ab3/" + "Cd5+".repeat(9);
  const keys = ["aws_secret_access_key=", "secretAccessKey: ", 'secretAccessKey="'];
  const afters = ["|x", ")", "]", "\\", "。", "-", "[REDACTED:jwt]", ""];

  it.each(keys.flatMap((key) => afters.map((after) => [key, after])))("is masked in %s before %j", (key, after) => {
    const result = redactText(`${key}${FORTY}${after}`);
    expect(result.value).not.toContain(FORTY);
    expect(result.value.endsWith(after)).toBe(true);
    if (key.startsWith("aws_")) expect(result.value).toContain("[REDACTED:aws_secret_key]");
  });

  it.each(keys)("is not masked in %s when a forty-first character of the set follows", (key) => {
    expect(redactText(`${key}${FORTY}Q`).value).toBe(`${key}${FORTY}Q`);
  });
});

describe("masking masked text again", () => {
  it.each([
    "?token=\n[REDACTED:jwt]",
    `https://h/?token=\n[REDACTED:environment_secret] ${VALUE}`,
    `?token=\n${VALUE}${PRIVATE_KEY}`,
    `password:\n${VALUE}${PRIVATE_KEY}`,
  ])("changes nothing in %#", (text) => {
    const once = redactText(text).value;
    expect(redactText(once).value).toBe(once);
  });
});

describe("the boundary corpus", () => {
  it.each(BASELINE_SEEDS)("seed %i covers everything the baseline covered, and settles in one pass", (seed) => {
    const lost: string[] = [];
    const unsettled: string[] = [];
    const before = baseline[seed]!.split(";");
    expect(before).toHaveLength(BASELINE_CASES_PER_SEED);
    valueEndCases(seed, BASELINE_CASES_PER_SEED).forEach((text, index) => {
      const read = maskedRanges(text, undefined);
      const now = covered(text.length, read.ranges);
      for (const range of before[index]!.split(" ").filter(Boolean)) {
        const [start, end] = range.split("-").map(Number);
        if (now.subarray(start, end).includes(0)) lost.push(`case ${index}: ${range}`);
      }
      if (maskedRanges(read.value, undefined).value !== read.value) unsettled.push(`case ${index}`);
    });
    expect(lost).toEqual([]);
    expect(unsettled).toEqual([]);
  });
});
