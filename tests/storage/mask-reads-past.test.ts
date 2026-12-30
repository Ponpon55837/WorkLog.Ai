// How far past its end a match reads (`past`) is worked out from the pattern; the engine reads again from a match
// only when something changes short of that place. Synthetic data only; credential shapes are put together at run time.
import { describe, expect, it } from "vitest";
import { detectorMatches, detectorReadings, readsPast } from "../../packages/storage/src/secret-redaction.js";

const body = (length: number): string => "a1B2c3D4e5F6g7H8i9J0".repeat(Math.ceil(length / 20)).slice(0, length);
const BEGIN = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
const END = ["-----END ", "PRIVATE KEY-----"].join("");
const SCHEME = ["x:", "//"].join("");

/** One text per pattern of the table, in table order, holding one match. */
const SAMPLES: readonly string[] = [
  `${BEGIN}\n${body(40)}\n${END}`,
  `PuTTY-User-Key-File-2: ${body(20)}\nPrivate-MAC: 0af3`,
  `ghp_${body(36)}`,
  `${"sk"}-ant-${body(30)}`,
  `${"sk"}-${body(30)}`,
  `xoxb-${body(30)}`,
  `xapp-1-${body(30)}`,
  `hooks.slack.com/services/T00/B00/${body(12)}`,
  `AIza${body(35)}`,
  `ya29.${body(30)}`,
  `AKIA${"1234567890ABCDEF"}`,
  `aws_secret_access_key = ${body(40)}`,
  `[REDACTED:aws_access_key] ${body(40)}`,
  `${SCHEME}user:p4ssw0rdX@host.example`,
  `${SCHEME}user:p4ss'w0rdX@host.example`,
  `eyJ${body(10)}.${body(12)}.${body(12)}`,
  `glpat-${body(24)}`,
  `authorization: Bearer ${body(20)}`,
  `cookie: sid=${body(20)}`,
  `password = ${"Zq9Wm4Xk7Tp2"}`,
  `?token=${body(12)}`,
  `AccountKey=${body(12)}`,
];
const PROBES = [..." \n\"'`<>@:;,./?#&=-_+()[]{}$\\*|aZ0"];
const PATTERNS = detectorReadings().length - 1;

describe("how far a match reads past its end", () => {
  it("has a sample for every pattern of the table", () => {
    expect(SAMPLES).toHaveLength(PATTERNS);
  });

  it.each(SAMPLES.map((sample, index) => ({ sample, index })))(
    "rule $index: nothing further on changes the match",
    ({ sample, index }) => {
      for (const tail of [" then plain words follow", "\n[REDACTED:jwt] more", " <private>a</private> end"]) {
        const text = sample + tail + " ".repeat(40);
        const [match] = detectorMatches(index, text);
        expect(match?.range, text).toBeDefined();
        for (let at = match!.seen; at < Math.min(text.length, match!.seen + 24); at += 1) {
          for (const probe of PROBES) {
            const changed = text.slice(0, at) + probe + text.slice(at + 1);
            expect(detectorMatches(index, changed)[0], `${at} ${JSON.stringify(probe)}`).toEqual(match);
          }
        }
      }
    },
  );

  it("counts what the check of an assigned value reads of the marker after it", () => {
    const rule = SAMPLES.findIndex((sample) => sample.startsWith("password"));
    const value = `password:\n${"Zq9Wm4Xk7Tp2"}`;
    const text = `${value}[REDACTED:jwt] more words`;
    const [match] = detectorMatches(rule, text);
    expect(match?.range).toBeDefined();
    const cut = value.length + 4;
    expect(detectorMatches(rule, `${text.slice(0, cut)}_${text.slice(cut + 1)}`)[0]?.range).toBeUndefined();
    expect(match!.seen).toBe(value.length + "[REDACTED:".length);
  });

  it("has no pattern that takes text again while it ignores case", () => {
    // Node 24 compares such a backreference some forty times slower once the text holds one character past U+00FF.
    const slow = detectorReadings().filter(({ pattern }) => pattern?.ignoreCase && /\\[1-9]/.test(pattern.source));
    expect(slow).toEqual([]);
  });

  it("works the number out from the parts of a pattern", () => {
    // What a greedy repeat or a trailing look-ahead looks at.
    expect(readsPast(/ab/g)).toBe(0);
    expect(readsPast(/a{4}/g)).toBe(0);
    expect(readsPast(/a{2,4}/g)).toBe(1);
    expect(readsPast(/ab+(?!cde)/g)).toBe(3);
    // What the later parts consume was read already.
    expect(readsPast(/x(?: BLOCK)?-----/g)).toBe(1);
    expect(readsPast(/a(?=bcd)bc/g)).toBe(1);
    // An atomic group reads as far as what it holds, not as far as its look-ahead and then again.
    expect(readsPast(/k(?=([0-9]{20,255}))\1/g)).toBe(1);
    // A backreference that is not the whole of the look-ahead before it takes nothing for sure.
    expect(readsPast(/(?=a([0-9]{3}))a\1/g)).toBe(3);
  });
});
