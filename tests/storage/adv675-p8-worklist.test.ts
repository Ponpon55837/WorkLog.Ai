// adv-675 part 8 (H-1): the fixed point of masking is computed by re-reading only around what was hidden
// (incremental lexing resumed at a synchronisation point), and that gives what reading the whole document again in
// every pass gives. Synthetic data only.
//
// Larger sample: ADV675_N=20000 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/adv675-p8-worklist.test.ts
import { describe, expect, it } from "vitest";
import {
  LONGEST_MARKER,
  MAX_BOUNDED_READ,
  detectorReadings,
  maskedRanges,
  maskingWork,
  readingOf,
  redactJsonText,
  redactNewValue,
  redactStoredValue,
  redactText,
} from "../../packages/storage/src/secret-redaction.js";
import { glueFragments, randomJsonValue, seededRandom } from "../storage/fixtures/redaction-fragments.js";

const N = Number(process.env.ADV675_N ?? 1200);

/** One run with every pass reading the whole document, one reading only around what changed. */
function both<T>(run: () => T): { whole: T; around: T; scanned: number; generations: number } {
  maskingWork.everywhere = true;
  let whole: T;
  try {
    whole = run();
  } finally {
    maskingWork.everywhere = false;
  }
  maskingWork.scanned = 0;
  maskingWork.generations = 0;
  const around = run();
  return { whole, around, scanned: maskingWork.scanned, generations: maskingWork.generations };
}

// Prefixes of every rule, repeated: the family that needs passes in proportion to its length (rt-675e), with pieces
// that let a rule with an unbounded repeat start far to the left of what changes.
const PIECES = [
  "AIza-",
  "-xoxb-",
  "glpat--",
  "-xapp-1-",
  "sk-ant-",
  "sk-",
  "ghp_",
  "github_pat_",
  "eyJ",
  "eyJa.",
  "hf_",
  "SG.",
  "npm_",
  "ya29.",
  "GOCSPX-",
  "AKIA",
  "password=",
  "token:",
  "secret=",
  "api_key=",
  "cookie: ",
  "Bearer ",
  "x://u:",
  "@",
  "[REDACTED:aws_access_key] ",
  "-----BEGIN ",
  ',password:"p4ss w0rd"@host.example',
  ' token: "ab cdefgh1"@h.example',
  "@h.example",
  ".bbbbbbbbbbbb.cccccccccccc",
  "\n",
  " ",
  '"',
  "'",
  "Authorization: Bearer ",
  "cookie: a=b; ",
  "?token=",
  "&key=",
  "AccountKey=",
  "aws_secret_access_key = ",
  "s3://k:",
  "eyJhbGciOiJ",
  "\\",
  "\t",
  "-----END PRIVATE KEY-----",
  "PuTTY-User-Key-File-2:",
  "Private-MAC: 0af3",
  "[REDACTED:google_api_key]",
  "é",
  "\u{1F600}",
  'secret = "',
  "pwd: ",
  "/",
  "=",
];
function repeated(random: () => number): string {
  let text = random() < 0.5 ? "log: " : "";
  const parts = 1 + Math.floor(random() * 3);
  for (let p = 0; p < parts; p += 1) {
    const a = PIECES[Math.floor(random() * PIECES.length)]!;
    const b = random() < 0.4 ? PIECES[Math.floor(random() * PIECES.length)]! : "";
    text += (a + b).repeat(1 + Math.floor(random() * (random() < 0.2 ? 700 : 80)));
    if (random() < 0.5) text += ["", " ", "\n", "x", "-", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"][Math.floor(random() * 6)];
  }
  return text;
}

describe("what a detector reads is worked out from its pattern", () => {
  it("reads a pattern's bounded parts, look-around and unbounded repeats", () => {
    expect(readingOf(/ab{2,5}c/g)).toEqual({ fixed: 7, failing: 7, back: 0 });
    expect(readingOf(/(?<![a-z])tok(?=([0-9]{3,9}))\1(?![0-9])/g)).toEqual({ fixed: 13, failing: 13, back: 1 });
    expect(readingOf(/(?:ab|cde)?x$/g)).toEqual({ fixed: 4, failing: 4, back: 0 });
    expect(readingOf(/\bkey\b\s?=/g)).toMatchObject({ fixed: 5, back: 1 });
    // A repeat with parts that can fail after it: a failing path reads all of the repeat.
    const open = readingOf(/id:[0-9]+\.[a-f]{2}/gi);
    expect(open).toMatchObject({ fixed: 6, failing: 6 });
    expect([..."09aF.x \n"].map((char) => open.repeats!(char.charCodeAt(0)))).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    // A repeat that ends the pattern fails only short of its least count: nothing unbounded on a failing path.
    expect(readingOf(/key=[^ ]{8,}/g)).toEqual({ fixed: 4, failing: 12, back: 0 });
    // Parts that cannot fail are no part of a failing path: an optional part, and a capture taken again right
    // after the look-ahead that holds it.
    expect(readingOf(/k[ ]*=(?=(\S*))\1/g).repeats!(32)).toBe(true);
    expect(readingOf(/k[ ]*=(?=(\S*))\1/g).repeats!(120)).toBe(false);
    expect(readingOf(/BEGIN-(?=([^]+?-END)|([^]*))\1\2/g)).toEqual({ fixed: 10, failing: 6, back: 0 });
    // The same capture taken again elsewhere can fail.
    expect(readingOf(/k(?=(\S*))x\1;/g).repeats!(120)).toBe(true);
    expect(() => readingOf(/(?<name>a)/g)).toThrow(/Cannot work out/);
  });

  it("M and L of the cost bound come from the detector table", () => {
    const readings = detectorReadings();
    const bounded = readings.filter((reading) => !reading.unbounded);
    expect(MAX_BOUNDED_READ).toBe(Math.max(...bounded.map((reading) => reading.failing + reading.back)) + 4);
    expect(LONGEST_MARKER).toBe("[REDACTED:connection_string_password]".length);
    // A literal that appears with a new marker lies within the first stretch read around it.
    for (const reading of readings.filter((entry) => entry.unbounded)) {
      const literal = readingOf(new RegExp(reading.literal));
      expect(literal.repeats, reading.literal).toBeUndefined();
      expect(literal.fixed).toBeLessThanOrEqual(MAX_BOUNDED_READ);
    }
    // Pinned: a rule that changes these changes the documented bound (SECURITY.md).
    expect({
      M: MAX_BOUNDED_READ,
      L: LONGEST_MARKER,
      rules: readings.length,
      unbounded: readings.filter((r) => r.unbounded).length,
      open: readings.filter((r) => r.open).length,
    }).toMatchInlineSnapshot(`
      {
        "L": 37,
        "M": 520,
        "open": 12,
        "rules": 23,
        "unbounded": 5,
      }
    `);
    // Every attempt of the others is bounded: n·(2M+L) holds for them alone (part 9, R8-1).
    for (const reading of readings.filter((r) => r.unbounded)) expect(reading.open, reading.literal).toBe(true);
    expect(readings.flatMap((r, index) => (r.open && !r.unbounded ? [`${index + 1} ${r.kind}`] : [])))
      .toMatchInlineSnapshot(`
      [
        "1 private_key",
        "2 private_key",
        "18 environment_secret",
        "19 environment_secret",
        "21 environment_secret",
        "22 environment_secret",
        "23 environment_secret",
      ]
    `);
    expect(readings.filter((r) => r.unbounded).map((r) => r.literal)).toMatchInlineSnapshot(`
      [
        "aws_secret_access_key",
        ":\\/\\/",
        ":\\/\\/",
        "eyJ",
        "api[_-]?key|secret|token|password",
      ]
    `);
  });
});

describe("reading only around what changed gives what reading everything again gives", () => {
  it("texts of repeated rule prefixes, with and without a length limit and authorised blocks", () => {
    const random = seededRandom(8675);
    let passes = 0;
    for (let i = 0; i < N; i += 1) {
      const text = repeated(random);
      const limit = random() < 0.12 ? 40 + Math.floor(random() * text.length) : undefined;
      const spans = random() < 0.6 ? [{ group: 1, start: 0, end: text.length }] : undefined;
      const { whole, around, generations } = both(() => maskedRanges(text, spans, limit));
      passes = Math.max(passes, generations);
      expect(around, JSON.stringify({ seed: 8675, i, text: text.slice(0, 200) })).toEqual(whole);
    }
    // The sample holds texts that need many passes, or the comparison says nothing.
    expect(passes).toBeGreaterThan(20);
  });

  it("the four inputs of rt-675e a fixed window around each change got wrong", () => {
    const inputs = [
      `log: ${"GOCSPX-ya29.".repeat(601)}${"-xapp-1-".repeat(466)}${"eyJa.-xapp-1-".repeat(456)}`,
      `log: ${"-xoxb-eyJa.".repeat(63)} ${"ya29.".repeat(79)}${"--xoxb".repeat(279)}-`,
      `${"x://u:@".repeat(50)}${"-xoxb-".repeat(309)}`,
      `${"ya29.".repeat(60)}${"-xapp-1--xoxb-".repeat(241)}`,
    ];
    for (const text of inputs) {
      const { whole, around } = both(() => redactText(text));
      expect(around).toEqual(whole);
      expect(around.value).not.toBe(text);
    }
  });

  it("a rule with an unbounded repeat matches from far to the left once what stopped it is hidden", () => {
    // The connection string had no `@` after its password while the quoted value held a space; with the value
    // hidden it has, 3,000 characters to the left of the change.
    const text = `x://u:${"a".repeat(3000)},password:"p4ss w0rd"@host.example`;
    const { whole, around, generations } = both(() => redactText(text));
    expect(around).toEqual(whole);
    expect(generations).toBeGreaterThan(1);
    expect(around.value).toBe("x://u:[REDACTED:connection_string_password]@host.example");
  });

  it("JSON documents: both layouts, strings written with escapes, keys, lists", () => {
    const random = seededRandom(31);
    for (let i = 0; i < N; i += 1) {
      let value = randomJsonValue(random);
      if (random() < 0.3) {
        value = {
          note: repeated(random).slice(0, 3000),
          list: [value, glueFragments(random, 3)],
          [random() < 0.5 ? "token" : 'k"ey']: repeated(random).slice(0, 500),
        };
      }
      let written = JSON.stringify(value);
      if (random() < 0.3) {
        written = written.replace(/[aeT=:-]/g, (char) =>
          random() < 0.3 ? `\\u00${char.charCodeAt(0).toString(16)}` : char,
        );
      }
      const { whole, around } = both(() => [
        redactJsonText(written, undefined, i % 2 === 0),
        redactStoredValue(value),
        redactNewValue(value as object),
      ]);
      expect(around, JSON.stringify({ seed: 31, i, written: written.slice(0, 300) })).toEqual(whole);
    }
  });
});

describe("cost: what is read after the first pass grows with the text, not with its square", () => {
  it("AIza- repeated: passes in proportion to the length, reading bounded by n·(2M+L)·r", () => {
    const rules = detectorReadings().length;
    const measured: Array<{ length: number; scanned: number; generations: number }> = [];
    for (const count of [800, 1600, 3200, 6400]) {
      const text = `Deploy log: ${"AIza-".repeat(count)} finished OK`;
      const { whole, around, scanned, generations } = both(() => redactText(text));
      expect(around).toEqual(whole);
      measured.push({ length: text.length, scanned, generations });
      // Every pass hides at least one stretch, so there are at most n passes; each reads one stretch per rule.
      expect(scanned).toBeLessThanOrEqual(
        text.length * rules + generations * rules * 2 * (2 * MAX_BOUNDED_READ + 3 * LONGEST_MARKER),
      );
    }
    // Passes grow with the length (321 at 32,024 characters), and so does the reading: twice the text, about twice the work.
    expect(measured[3]!.generations).toBeGreaterThan(300);
    for (let at = 1; at < measured.length; at += 1) {
      expect(measured[at]!.scanned / measured[at - 1]!.scanned).toBeLessThan(2.3);
    }
  });
});

// Found by running the generators above against wrong versions of the engine (p8/mutants8.py of the probe:
// WL3, WL4, WL5, WL9); each is the shortest input that told one of them from the right one.
describe("H-1: boundaries of a re-read", () => {
  const CASES: Array<{
    name: string;
    value: string;
    spans?: Array<{ group: number; start: number; end: number }>;
    stored: string;
  }> = [
    {
      name: "a match found while re-reading sets the place the earlier matches resume from (1)",
      value:
        "sk_live_" +
        "a1B2c3D4e5F6g7H8i9J0k1L2m<private>3N4o5P6q7R8.bbbbbbbbbb &token=Authorization: Bearer {{x}}#Authorization: Bearer PuTT</private>Y-User-Key-File-2:</private>",
      stored:
        "[REDACTED:environment_secret]<private>3N4o5P6q7R8.bbbbbbbbbb &token=[REDACTED:environment_secret] Bearer {{x}}#Authorization: Bearer [REDACTED:environment_secret]",
      spans: [
        {
          group: 1,
          start: 67,
          end: 164,
        },
      ],
    },
    {
      name: "a match found while re-reading sets the place the earlier matches resume from (2)",
      value:
        "AKIA" + "1234567890ABCDEF\n&token=password=/Authorization: Bearer </private>Authorization: Bearer password=",
      stored:
        "[REDACTED:aws_access_key]\n&token=[REDACTED:environment_secret] Bearer </private>Authorization: Bearer [REDACTED:environment_secret]",
      spans: [
        {
          group: 1,
          start: 0,
          end: 101,
        },
      ],
    },
    {
      name: "a match found while re-reading sets the place the earlier matches resume from (3)",
      value:
        "?access_token=Authorization: Bearer <PRIVATE>Authorization: Bearer .[REDACTED:aws_access_key]\nbearer <private>",
      stored:
        "?access_token=[REDACTED:environment_secret] Bearer <PRIVATE>Authorization: Bearer [REDACTED:environment_secret]\nbearer <private>",
      spans: [
        {
          group: 1,
          start: 28,
          end: 110,
        },
      ],
    },
    {
      name: "re-reads past a change by what a rule reads behind it",
      value: "pwd: aws_secret_access_key = pwd: aws_secret_access_key = ",
      stored: "pwd: [REDACTED:environment_secret] = pwd: [REDACTED:environment_secret] = ",
    },
    {
      name: "a match that runs past the re-read moves its end",
      value:
        "pwd: aws_secret_access_key = pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: AKIAx://u:AKIAx://u:AKIAx://u:-xoxb-",
      stored:
        "pwd: [REDACTED:environment_secret] = pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: pwd: [REDACTED:environment_secret]",
      spans: [
        {
          group: 1,
          start: 0,
          end: 200,
        },
      ],
    },
    {
      name: "a change inside a match found while re-reading resumes from that match's start",
      value:
        "${VAR}pwd: aws_secret_access_key = ${VAR}pwd: aws_secret_access_key = hunter2hunter2hunter2hunter2hunter2hunter2hunter2hunter2token:ghp_token:ghp_token:ghp_github_pat_eyJ",
      stored:
        "${VAR}pwd: [REDACTED:environment_secret] = ${VAR}pwd: [REDACTED:environment_secret] = hunter2hunter2hunter2hunter2hunter2hunter2hunter2hunter2token:ghp_token:[REDACTED:environment_secret]",
      spans: [
        {
          group: 1,
          start: 0,
          end: 170,
        },
      ],
    },
  ];
  it.each(CASES)("$name", ({ value, spans, stored }) => {
    expect(maskedRanges(value, spans, undefined).value).toBe(stored);
  });
});
