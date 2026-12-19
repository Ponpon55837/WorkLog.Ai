import { describe, expect, it } from "vitest";
import { parseArchitectureDiagram, reportPresentationStateSchema } from "../../packages/schema/src/index.js";
import type { ProjectDataRow, ProjectDataTable } from "../../packages/core/src/index.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { REDACTABLE_FIELDS, redactRow } from "../../packages/storage/src/project-data-export.js";
import {
  redactJsonText,
  redactStoredValue,
  redactText,
  redactValue,
} from "../../packages/storage/src/secret-redaction.js";
import { doublingGrowth } from "../helpers/timing.js";
import { REDACTION_JSON_KEYS, glueFragments, randomJsonValue, seededRandom } from "./fixtures/redaction-fragments.js";

// Fictional data only. Fixed seeds: a failure names the seed and the input, and replays.
const SEEDS = [1, 2, 3];
const CASES_PER_SEED = 4000;
const MAX_MARKER_LENGTH = "[REDACTED:connection_string_password]".length;
const LINEAR_TIME_UNITS = 125_000;
// Doubling the value should about double the time; a quadratic scan quadruples it.
const MAX_DOUBLING_RATIO = 3.2;
const RATIO_BASELINE_FLOOR_MS = 10;

function shape(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(shape).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .map(([key, child]) => `${JSON.stringify(key)}:${shape(child)}`)
      .join(",")}}`;
  }
  return typeof value;
}

function eachCase(run: (random: () => number, seed: number) => void): void {
  for (const seed of SEEDS) {
    const random = seededRandom(seed);
    for (let index = 0; index < CASES_PER_SEED; index += 1) run(random, seed);
  }
}

// #675: export re-reads stored text, where a private tag is text; a write of new text hides its blocks. The two make
// the same of every value without a tag. Of a value with one, export makes what the re-read of the value makes, and
// never a block marker.
const TAGGED = /<private>/i;
const BLOCK_MARKER = "[REDACTED:private_block]";
function writtenAsExportReads<T>(value: T, json: string) {
  if (!TAGGED.test(json)) return redactValue(value);
  const reread = redactStoredValue(value);
  // No block marker is made: the result holds at most those the value came with.
  const markers = (text: string) => text.split(BLOCK_MARKER).length - 1;
  expect(markers(JSON.stringify(reread.value)), json).toBeLessThanOrEqual(markers(json));
  return reread;
}

describe("redaction properties", () => {
  it("keeps the JSON structure: only string values may change", () => {
    eachCase((random, seed) => {
      const text = JSON.stringify(randomJsonValue(random));
      const redacted = redactJsonText(text).value;
      expect(shape(JSON.parse(redacted)), `seed ${seed}: ${text}`).toBe(shape(JSON.parse(text)));
    });
  });

  it("is idempotent for text and for JSON, and the second pass counts nothing", () => {
    for (const text of [`https://glpat-${"a1B2c3D4e5F6g7H8i9J0"}@gitlab.com/x.git`, `${"-xoxb-".repeat(2000)}`]) {
      const once = redactText(text);
      expect(redactText(once.value).value).toBe(once.value);
      expect(redactText(once.value).redactions.total).toBe(0);
    }
    eachCase((random, seed) => {
      const text = glueFragments(random, 8);
      const once = redactText(text);
      const twice = redactText(once.value);
      expect(twice.value, `seed ${seed}: ${text}`).toBe(once.value);
      expect(twice.redactions.total, `seed ${seed}: ${text}`).toBe(0);
      const json = JSON.stringify(randomJsonValue(random));
      const jsonOnce = redactJsonText(json);
      const jsonTwice = redactJsonText(jsonOnce.value);
      expect(jsonTwice.value, `seed ${seed}: ${json}`).toBe(jsonOnce.value);
      expect(jsonTwice.redactions.total, `seed ${seed}: ${json}`).toBe(0);
    });
  });

  it("does not change on export what was already stored: write and export are one function", () => {
    eachCase((random, seed) => {
      const value = randomJsonValue(random);
      const stored = JSON.stringify(redactValue(value).value);
      const exported = redactJsonText(stored);
      expect(exported.value, `seed ${seed}: ${JSON.stringify(value)}`).toBe(stored);
      expect(exported.redactions.total).toBe(0);
    });
  });

  it("never nests a marker or leaves a stray bracket after one, and grows by at most one marker per mask", () => {
    eachCase((random, seed) => {
      const text = glueFragments(random, 8).replaceAll("[REDACTED", "[redacted");
      const { value, redactions } = redactText(text);
      expect(value, `seed ${seed}: ${text}`).not.toContain("[REDACTED:[REDACTED:");
      if (!text.includes("]")) expect(value, `seed ${seed}: ${text}`).not.toMatch(/\[REDACTED:[a-z_]+\]\]/);
      expect(value.length, `seed ${seed}: ${text}`).toBeLessThanOrEqual(
        text.length + MAX_MARKER_LENGTH * Math.max(redactions.total, 1),
      );
    });
  });

  it("masks a value under a credential key whenever the text scanner masks it in `key: value` text", () => {
    const keys = ["password", "api_key", "secret", "dbToken", "passphrase"];
    eachCase((random, seed) => {
      const key = keys[Math.floor(random() * keys.length)]!;
      const value = glueFragments(random, 3).replace(/["\\\p{Cc}]/gu, "x");
      const fromObject = (redactValue({ [key]: value }).value as Record<string, string>)[key];
      const text = redactText(`"${key}":"${value}"`).value;
      const prefix = `"${key}":"`;
      if (text === `${prefix}${value}"`) return;
      expect(fromObject, `seed ${seed}: ${key}=${value}`).not.toBe(value);
    });
  });

  it("keeps a 300-character presentation title valid after it is stored and exported", () => {
    const glue = `https://glpat-${"a1B2c3D4e5F6g7H8i9J0".repeat(1)}@gitlab.com/x.git`;
    const marked = redactText(glue).value;
    const title = `${marked}${"t".repeat(300 - marked.length)}`;
    const raw = `${glue}${"t".repeat(300 - marked.length)}`;
    const state = { pinned: [], hidden: [], overrides: [{ section: "themes", ordinal: 0, title: raw, detail: "d" }] };
    const stored = JSON.stringify(redactValue(state).value);
    expect(JSON.parse(stored).overrides[0].title).toBe(title);
    expect(title).toHaveLength(300);
    expect(reportPresentationStateSchema.safeParse(JSON.parse(stored)).success).toBe(true);
    const exported = redactJsonText(stored).value;
    expect(exported).toBe(stored);
    expect(reportPresentationStateSchema.safeParse(JSON.parse(exported)).success).toBe(true);
  });

  it("masks every entry from a private key's header to its footer in other sections, keeping every entry", () => {
    const value = {
      outcomes: ["header -----BEGIN PRIVATE KEY----- first"],
      scope: ["src"],
      decisions: [],
      verification: ["checked"],
      nextSteps: ["footer -----END PRIVATE KEY----- too"],
    };
    const masked = {
      outcomes: ["header [REDACTED:private_key]"],
      scope: ["[REDACTED:private_key]"],
      decisions: [],
      verification: ["[REDACTED:private_key]"],
      nextSteps: ["[REDACTED:private_key] too"],
    };
    const exported = redactJsonText(JSON.stringify(value));
    expect(JSON.parse(exported.value)).toEqual(masked);
    expect(exported.redactions).toEqual({ total: 4, byKind: { private_key: 4 } });
    expect(redactValue(value).value).toEqual(masked);
  });

  it("masks credential-named keys in a stored detail object when it is written", () => {
    const { value, redactions } = redactValue({ password: "Hunter2abcd", authorization: "Bearer abcdefgh1234" });
    expect(value).toEqual({
      password: "[REDACTED:environment_secret]",
      authorization: "Bearer [REDACTED:environment_secret]",
    });
    expect(redactions.total).toBe(2);
  });

  it("masks the same connection string the same way every time", () => {
    for (const text of [
      `https://glpat-${"a1B2c3D4e5F6g7H8i9J0"}@gitlab.com/x.git`,
      `https://ghp_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}@github.com/o/r.git`,
      `${"-xoxb-".repeat(2000)}`,
    ]) {
      const once = redactText(text).value;
      expect(redactText(once).value).toBe(once);
      expect(once).not.toContain("[REDACTED:[REDACTED:");
    }
  });
});

const KEY_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
const LONG_VALUE = `Zq9${"x7Kp2".repeat(300)}`;
const SECRET_MARKER = "[REDACTED:environment_secret]";
const MARKERS = /\[REDACTED:[a-z_]+\]/g;

function bothWays(value: unknown): { written: unknown; exported: unknown; text: string } {
  const text = JSON.stringify(value);
  return { written: redactValue(value).value, exported: JSON.parse(redactJsonText(text).value), text };
}

describe("redaction across values and under credential keys", () => {
  it("masks a private key split across list entries or sibling fields, keeping every entry in place", () => {
    const cases: unknown[] = [
      {
        type: "command",
        lines: [
          "$ cat id_rsa",
          "-----BEGIN OPENSSH PRIVATE KEY-----",
          KEY_BODY,
          KEY_BODY,
          "-----END OPENSSH PRIVATE KEY-----",
          "$ exit",
        ],
      },
      { notes: ["Added key -----BEGIN EC PRIVATE KEY-----", KEY_BODY, "-----END EC PRIVATE KEY----- to fixtures"] },
      { lines: ["-----BEGIN PGP PRIVATE KEY BLOCK-----", "", KEY_BODY, "-----END PGP PRIVATE KEY BLOCK-----"] },
      { lines: ["PuTTY-User-Key-File-2: ssh-rsa", "Private-Lines: 1", KEY_BODY, "Private-MAC: 0af3"] },
      { before: `-----BEGIN PRIVATE KEY-----\n${KEY_BODY}`, after: `${KEY_BODY}\n-----END PRIVATE KEY-----` },
    ];
    for (const value of cases) {
      const { written, exported, text } = bothWays(value);
      for (const result of [written, exported]) {
        expect(JSON.stringify(result), text).not.toContain("MIIEvQIB");
        expect(shape(result), text).toBe(shape(value));
      }
      expect(exported, text).toEqual(written);
    }
    const { written } = bothWays(cases[1]);
    expect(written).toEqual({
      notes: ["Added key [REDACTED:private_key]", "[REDACTED:private_key]", "[REDACTED:private_key] to fixtures"],
    });
    // One marker in each of the three entries, and one count for each marker.
    expect(redactValue(cases[1]).redactions).toEqual({ total: 3, byKind: { private_key: 3 } });
    const lines = (bothWays(cases[0]).written as { lines: string[] }).lines;
    expect([lines[0], lines[5]]).toEqual(["$ cat id_rsa", "$ exit"]);
  });

  it("masks the whole value under a credential key even when it holds a newline or is longer than 1 KiB", () => {
    const cases: Array<Record<string, string>> = [
      { password: "Hunter2abcd\n" },
      { db_password: "Hunter2abcd\r\n" },
      { secret: "line1\nHunter2abcd" },
      { token: LONG_VALUE },
      { client_secret: LONG_VALUE },
      { cookie: "a=1\nsession=SuperSecretSess10n" },
      { token: "Ab3defghijkl\n" },
    ];
    for (const value of cases) {
      const key = Object.keys(value)[0]!;
      const { written, exported, text } = bothWays(value);
      expect(written, text).toEqual({ [key]: SECRET_MARKER });
      expect(exported, text).toEqual({ [key]: SECRET_MARKER });
    }
    expect(redactValue({ token: "line1\nline two" }).value).toEqual({ token: "line1\nline two" });
  });

  it("judges a long value under a credential key in linear time", () => {
    // The cookie judge is cheaper per character, so it gets eight times the input to keep its half run above the floor.
    const unitsByKey = { password: LINEAR_TIME_UNITS, token: LINEAR_TIME_UNITS, cookie: LINEAR_TIME_UNITS * 8 };
    for (const [key, units] of Object.entries(unitsByKey)) {
      const half = `${"Ab3=".repeat(units / 2)}\n`;
      const full = `${"Ab3=".repeat(units)}\n`;
      expect(redactValue({ [key]: full }).value).toEqual({ [key]: SECRET_MARKER });
      const { smallMs, largeMs } = doublingGrowth({
        small: () => redactValue({ [key]: half }),
        large: () => redactValue({ [key]: full }),
        floorMs: RATIO_BASELINE_FLOOR_MS,
        withinLimit: (small, large) => large < small * MAX_DOUBLING_RATIO,
      });
      expect(largeMs, key).toBeLessThan(smallMs * MAX_DOUBLING_RATIO);
    }
  });

  it("gates a document only on literals the detectors and the key rules need, so export equals write", () => {
    const cases: unknown[] = [
      { accessKey: "minioAdmin12345" },
      { s3: { access_key: "minioAdmin12345" } },
      { "api.key": "Zx81kq0Pm2ab" },
      { pass_word: "Hunter2abcd" },
      { to_ken: "Zx81kq0Pm2ab" },
      { "sec.ret": "Hunter2abcd" },
      { p_w_d: "Hunter2abcd" },
      { note: "accessKey: minioAdmin12345" },
      { note: "--access_key=minioAdmin12345" },
      { note: "PrimaryKey=abcdefgh12345" },
    ];
    for (const value of cases) {
      const { written, exported, text } = bothWays(value);
      expect(JSON.stringify(written), text).toContain("[REDACTED:");
      expect(exported, text).toEqual(written);
    }
  });

  it("exports exactly what writing produces, and returns untouched text when nothing is masked", () => {
    const keys = [
      ...REDACTION_JSON_KEYS,
      "accessKey",
      "access_key",
      "api.key",
      "pass_word",
      "to_ken",
      "sec-ret",
      "p.w.d",
      "client_secret",
      "primaryKey",
      "db.credentials",
      "max_tokens",
      "passwordHash",
    ];
    eachCase((random, seed) => {
      const leaf = (): unknown => {
        const pick = random();
        if (pick < 0.7) return glueFragments(random, 4);
        if (pick < 0.8) return Math.floor(random() * 1e12);
        if (pick < 0.9) return random() < 0.5;
        return null;
      };
      const node = (depth: number): unknown => {
        const pick = random();
        if (depth > 2 || pick < 0.4) return leaf();
        if (pick < 0.7) return Array.from({ length: Math.floor(random() * 4) }, () => node(depth + 1));
        return Object.fromEntries(
          Array.from({ length: Math.floor(random() * 4) }, () => [
            keys[Math.floor(random() * keys.length)]!,
            node(depth + 1),
          ]),
        );
      };
      const value = node(0);
      const text = JSON.stringify(value);
      const written = writtenAsExportReads(value, text);
      const exported = redactJsonText(text);
      expect(exported.value, `seed ${seed}: ${text}`).toBe(
        written.redactions.total === 0 ? text : JSON.stringify(written.value),
      );
      expect(exported.redactions, `seed ${seed}: ${text}`).toEqual(written.redactions);
    });
  });

  it("masks a repeated token prefix until nothing changes, keeping the text around it", () => {
    for (const unit of ["-xoxb-", "AIza-", "glpat--", "-xapp-1-", "ya29.-"]) {
      for (const count of [67, 134, 400]) {
        const text = `Deploy log: ${unit.repeat(count)} finished OK`;
        const once = redactText(text);
        expect(once.value, `${unit} x${count}`).toMatch(/^Deploy log: \S* finished OK$/);
        expect(redactText(once.value).value).toBe(once.value);
        expect(once.redactions.total).toBe((once.value.match(MARKERS) ?? []).length);
      }
    }
  });

  it("counts one redaction per marker left in the output", () => {
    eachCase((random, seed) => {
      const text = glueFragments(random, 8).replaceAll("[REDACTED", "[redacted");
      const { value, redactions } = redactText(text);
      expect(redactions.total, `seed ${seed}: ${text}`).toBe((value.match(MARKERS) ?? []).length);
    });
    const notes = `rotated sk-${"a1B2c3D4e5".repeat(3)} then ${"AIza-".repeat(80)} finished OK`;
    const { value, redactions } = redactText(notes);
    expect(redactions).toEqual({ total: 5, byKind: { openai_token: 1, google_api_key: 4 } });
    expect(redactions.total).toBe((value.match(MARKERS) ?? []).length);
    expect(value).toBe(`rotated [REDACTED:openai_token] then ${"[REDACTED:google_api_key]".repeat(4)} finished OK`);
  });

  it("gives a value under a credential key the content rule's kind, and counts it once", () => {
    expect(redactValue({ password: `sk-${"a1B2c3D4e5".repeat(3)}` })).toEqual({
      value: { password: "[REDACTED:openai_token]" },
      redactions: { total: 1, byKind: { openai_token: 1 } },
    });
    expect(redactValue({ password: "<private>Hunter2abcd</private>" })).toEqual({
      value: { password: "[REDACTED:private_block]" },
      redactions: { total: 1, byKind: { private_block: 1 } },
    });
    expect(redactValue({ secret: "note <private>x</private> Hunter2" })).toEqual({
      value: { secret: SECRET_MARKER },
      redactions: { total: 1, byKind: { environment_secret: 1 } },
    });
  });

  it("rewrites only the masked strings of stored JSON and copies every other character as written", () => {
    const masked = (text: string) => text.replaceAll('"Hunter2abcd"', `"${SECRET_MARKER}"`);
    const flat = `{"n":9007199254740993,"f":1e400,"d":"a","d":"b", "x" : [1.50, "keep", -0E+2],\n "password":"Hunter2abcd"}`;
    const deep = `${"[".repeat(20_000)}{"password":"Hunter2abcd","n":9007199254740993}${"]".repeat(20_000)}`;
    for (const text of [flat, deep]) {
      const { value, redactions } = redactJsonText(text);
      expect(value).toBe(masked(text));
      expect(redactions).toEqual({ total: 1, byKind: { environment_secret: 1 } });
    }
    const skeleton = (text: string) => text.replace(/"(?:[^"\\]|\\.)*"/g, "S");
    eachCase((random, seed) => {
      const text = JSON.stringify(randomJsonValue(random), null, random() < 0.5 ? 2 : undefined);
      const { value } = redactJsonText(text);
      expect(skeleton(value), `seed ${seed}: ${text}`).toBe(skeleton(text));
    });
  });
});

const FOREIGN_NUMBERS = ["9007199254740993", "1e400", "-0", "1.10", "1E2", "0.000", "12345678901234567890"];
const FOREIGN_KEYS = [...REDACTION_JSON_KEYS, "1", "20", "access_key", "pass_word", "n"];
/** Tokens of JSON text, cut by a regular expression rather than the product scanner. */
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\]:,]|-?[0-9][0-9.eE+-]*|true|false|null|\s+/g;

/** JSON text as a hand-edited or foreign export may spell it: odd spacing, escapes, big numbers, repeated keys. */
function foreignJson(random: () => number): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const space = () => pick(["", "", " ", "\n  ", "\t"]);
  const text = (value: string) =>
    JSON.stringify(value).replace(/[A-Za-z]/g, (letter) =>
      random() < 0.1 ? `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}` : letter,
    );
  const node = (depth: number): string => {
    const choice = random();
    if (depth > 2 || choice < 0.45) return text(glueFragments(random, 4));
    if (choice < 0.6) return pick([...FOREIGN_NUMBERS, "true", "false", "null"]);
    if (choice < 0.8) {
      const items = Array.from({ length: Math.floor(random() * 4) }, () => space() + node(depth + 1) + space());
      return `[${items.join(",")}]`;
    }
    const keys = Array.from({ length: Math.floor(random() * 4) }, () => pick(FOREIGN_KEYS));
    if (keys.length > 0 && random() < 0.3) keys.push(keys[0]!);
    return `{${keys.map((key) => `${space()}${text(key)}${space()}:${space()}${node(depth + 1)}`).join(",")}}`;
  };
  return space() + node(0) + space();
}

describe("redaction of stored JSON text as written", () => {
  it("changes only strings it masks; every other token, and every string it does not mask, stays byte for byte", () => {
    eachCase((random, seed) => {
      const text = foreignJson(random);
      const once = redactJsonText(text);
      const before = text.match(JSON_TOKEN) ?? [];
      const after = once.value.match(JSON_TOKEN) ?? [];
      expect(after.length, `seed ${seed}: ${text}`).toBe(before.length);
      before.forEach((token, index) => {
        const output = after[index]!;
        if (output === token) return;
        expect(token.startsWith('"'), `seed ${seed}: ${text}`).toBe(true);
        expect(JSON.parse(output) as string, `seed ${seed}: ${text}`).toMatch(/\[REDACTED:[a-z_]+\]/);
      });
      const twice = redactJsonText(once.value);
      expect(twice.value, `seed ${seed}: ${text}`).toBe(once.value);
      expect(twice.redactions.total, `seed ${seed}: ${text}`).toBe(0);
    });
  });

  it("masks every value of a repeated credential key", () => {
    const { value, redactions } = redactJsonText('{"password":"Hunter2abcd","password":"x"}');
    expect(value).toBe(`{"password":"${SECRET_MARKER}","password":"x"}`);
    expect(redactions.total).toBe(1);
  });

  it("keeps every key of a deep document while masking a private key across its fields", () => {
    const inner = JSON.stringify({
      before: `-----BEGIN PRIVATE KEY-----\n${KEY_BODY}`,
      mid: { n: 1 },
      after: `${KEY_BODY}\n-----END PRIVATE KEY-----`,
      keep: 1,
    });
    const text = `${'{"x":'.repeat(7_000)}${inner}${"}".repeat(7_000)}`;
    const { value } = redactJsonText(text);
    expect(value).not.toContain("MIIEvQIB");
    expect(value).toContain('"mid":{"n":1}');
    expect(value).toContain('"after":"[REDACTED:private_key]"');
    expect(value).toContain('"keep":1');
  });

  it("is a fixed point over a container's strings, not only over each string", () => {
    const cases = [
      {
        a: "PuTTY-User-Key-File-2: ssh-rsa -----BEGIN PRIVATE KEY----- Private-MAC: 0af3",
        b: `${KEY_BODY} -----END PRIVATE KEY----- tail Private-MAC: 0af3`,
      },
      {
        a: "'-----BEGIN RSA PRIVATE KEY-----PuTTY-User-Key-File-2: null -----END PRIVATE KEY-----null",
        b: "x Private-MAC: 0af3 y -----END PRIVATE KEY----- z",
      },
    ];
    for (const value of cases) {
      const once = redactValue(value);
      const twice = redactValue(once.value);
      expect(twice.value, JSON.stringify(value)).toEqual(once.value);
      expect(twice.redactions.total, JSON.stringify(value)).toBe(0);
    }
    eachCase((random, seed) => {
      const long = () => {
        let text = "";
        const length = 150 + Math.floor(random() * 450);
        while (text.length < length) text += glueFragments(random, 4);
        return text;
      };
      const value = Object.fromEntries(
        Array.from({ length: 2 + Math.floor(random() * 2) }, (_, i) => [`k${i}`, long()]),
      );
      const once = redactValue(value);
      const twice = redactValue(once.value);
      expect(twice.value, `seed ${seed}: ${JSON.stringify(value)}`).toEqual(once.value);
      expect(twice.redactions.total, `seed ${seed}: ${JSON.stringify(value)}`).toBe(0);
    });
    // 12,000 documents of up to three 600-character strings, each redacted twice: several seconds on a loaded runner.
  }, 60_000);
});

describe("redaction of one stored field as one document", () => {
  const markersIn = (text: string) => (text.match(MARKERS) ?? []).length;
  const keyedSorted = (summary: { byKind: Record<string, number | undefined> }) =>
    JSON.stringify(Object.entries(summary.byKind).sort());

  it("counts exactly the markers it adds, on write, export and text", () => {
    eachCase((random, seed) => {
      const value = randomJsonValue(random);
      const json = JSON.stringify(value);
      const label = `seed ${seed}: ${json}`;
      const exported = redactJsonText(json);
      const written = writtenAsExportReads(value, json);
      const text = glueFragments(random, 8);
      const masked = redactText(text);
      // A written object keeps one of two keys masked to the same marker, so its count is checked against export's.
      expect(written.redactions.total, label).toBe(exported.redactions.total);
      for (const [input, output, total] of [
        [json, exported.value, exported.redactions.total],
        [text, masked.value, masked.redactions.total],
      ] as const) {
        // Nothing counted exactly when nothing changed; between the markers added and all markers left otherwise.
        expect(total === 0, label).toBe(output === input);
        expect(total, label).toBeGreaterThanOrEqual(markersIn(output) - markersIn(input));
        expect(total, label).toBeLessThanOrEqual(markersIn(output));
        if (markersIn(input) === 0) expect(total, label).toBe(markersIn(output));
      }
    });
  });

  it("keeps the later of two keys masked to the same marker on write, and counts both", () => {
    const token = (fill: string) => `gh${""}p_${fill.repeat(36)}`;
    const value = { [token("A")]: 1, [token("B")]: 2, keep: "x" };
    const written = redactValue(value);
    const exported = redactJsonText(JSON.stringify(value));
    expect(written.value).toEqual({ "[REDACTED:github_token]": 2, keep: "x" });
    expect(written.redactions).toEqual({ total: 2, byKind: { github_token: 2 } });
    expect(exported.value).toBe('{"[REDACTED:github_token]":1,"[REDACTED:github_token]":2,"keep":"x"}');
    expect(exported.redactions).toEqual(written.redactions);
    expect(JSON.parse(exported.value)).toEqual(written.value);
  });

  it("hides exactly the hits of a text that needs many passes to settle, keeping every other word", () => {
    const openai = `sk-${"a1B2c3D4e5".repeat(3)}`;
    const text = `部署紀錄：輪替了金鑰 ${openai} 之後 ${"AIza-".repeat(80)}完成，沒有其他問題。\n第二行 keep`;
    const once = redactText(text);
    expect(once).toEqual({
      value: `部署紀錄：輪替了金鑰 [REDACTED:openai_token] 之後 ${"[REDACTED:google_api_key]".repeat(4)}完成，沒有其他問題。\n第二行 keep`,
      redactions: { total: 5, byKind: { openai_token: 1, google_api_key: 4 } },
    });
    expect(redactText(once.value).value).toBe(once.value);
    // In a JSON document the text settles on the same hits.
    const written = redactValue({ notes: [text, "second entry"] }).value;
    expect(written.notes[0]).not.toContain("AIza");
    expect(written.notes[0]).toBe(once.value);
    expect(written.notes[1]).toBe("second entry");
    expect(redactJsonText(JSON.stringify({ notes: [text, "second entry"] })).value).toBe(
      JSON.stringify({ notes: written.notes }),
    );
  });

  it("writes what export makes of the same document, kinds included", () => {
    eachCase((random, seed) => {
      const value = randomJsonValue(random);
      const json = JSON.stringify(value);
      const written = writtenAsExportReads(value, json);
      const exported = redactJsonText(json);
      expect(JSON.parse(exported.value), `seed ${seed}: ${json}`).toEqual(written.value);
      expect(keyedSorted(exported.redactions), `seed ${seed}: ${json}`).toBe(keyedSorted(written.redactions));
    });
  });

  it("keeps an architecture diagram within its limits, whole markers only, with one count per marker", () => {
    const sized = (random: () => number, min: number, max: number) => {
      const length = min + Math.floor(random() * (max - min));
      let text = "";
      while (text.length < length) text += glueFragments(random, 4);
      return text.slice(0, length).replaceAll("[REDACTED", "[redacted").trim() || "x";
    };
    for (const seed of SEEDS) {
      const random = seededRandom(seed);
      for (let index = 0; index < 400; index += 1) {
        const source = JSON.stringify({
          version: 1,
          nodes: [
            { id: "a", label: sized(random, 160, 200), description: sized(random, 960, 1_000) },
            { id: "b", label: sized(random, 160, 200), source: { path: "src/b.ts" } },
          ],
          groups: [{ id: "g", label: sized(random, 160, 200), description: sized(random, 960, 1_000) }],
          edges: [{ id: "e", from: "a", to: "b", label: sized(random, 160, 200) }],
          paths: [{ id: "p", label: sized(random, 160, 200), edgeIds: ["e"] }],
        });
        if (!parseArchitectureDiagram(source)) continue;
        const once = redactArchitectureDiagramSource(source);
        const diagram = parseArchitectureDiagram(once.value);
        expect(diagram, `seed ${seed}: ${source}`).toBeDefined();
        const fields = [
          ...diagram!.nodes.flatMap((node) => [[node.label, 200] as const, [node.description ?? "", 1_000] as const]),
          ...diagram!.groups.flatMap((group) => [
            [group.label, 200] as const,
            [group.description ?? "", 1_000] as const,
          ]),
          ...diagram!.edges.map((edge) => [edge.label ?? "", 200] as const),
          ...diagram!.paths.map((path) => [path.label, 200] as const),
        ];
        for (const [field, limit] of fields) {
          expect(field.length, `seed ${seed}: ${field}`).toBeLessThanOrEqual(limit);
          expect(field, `seed ${seed}`).toBe(field.trimEnd());
          expect(field.replace(MARKERS, ""), `seed ${seed}: ${field}`).not.toContain("[REDACTED");
        }
        expect(once.redactions.total, `seed ${seed}: ${source}`).toBe(markersIn(once.value));
        expect(once.value, `seed ${seed}`).toContain('"src/b.ts"');
        const twice = redactArchitectureDiagramSource(once.value);
        expect(twice.value, `seed ${seed}`).toBe(once.value);
        expect(twice.redactions.total).toBe(0);
      }
    }
  });
});

describe("redaction of a stored row", () => {
  it("returns the same row object with no count on a second pass, for every table and an architecture diagram", () => {
    const sized = (random: () => number, min: number, max: number) => {
      const length = min + Math.floor(random() * (max - min));
      let text = "";
      while (text.length < length) text += glueFragments(random, 4);
      return text.slice(0, length).trim() || "x";
    };
    // Every table per case, so fewer cases than the other properties.
    for (const seed of SEEDS) {
      const random = seededRandom(seed);
      for (let index = 0; index < 300; index += 1) {
        for (const [table, fields] of Object.entries(REDACTABLE_FIELDS) as Array<
          [ProjectDataTable, readonly string[]]
        >) {
          const row: Record<string, unknown> = { id: "row" };
          for (const field of fields) {
            row[field] = field.endsWith("_json")
              ? random() < 0.5
                ? foreignJson(random)
                : JSON.stringify(randomJsonValue(random))
              : glueFragments(random, 6);
          }
          if (table === "session_diagrams") {
            row.kind = "architecture";
            row.source = JSON.stringify({
              version: 1,
              nodes: [
                { id: "a", label: sized(random, 150, 200), description: sized(random, 900, 1_000) },
                { id: "b", label: sized(random, 150, 200) },
              ],
              groups: [{ id: "g", label: sized(random, 150, 200), description: sized(random, 900, 1_000) }],
              edges: [{ id: "e", from: "a", to: "b", label: sized(random, 150, 200) }],
              paths: [{ id: "p", label: sized(random, 150, 200), edgeIds: ["e"] }],
            });
            if (!parseArchitectureDiagram(row.source as string)) continue;
          }
          const once = redactRow(table, row as ProjectDataRow, redactArchitectureDiagramSource);
          if (table === "session_diagrams") {
            expect(parseArchitectureDiagram(once.row.source as string), `seed ${seed}`).toBeDefined();
          }
          const twice = redactRow(table, once.row, redactArchitectureDiagramSource);
          expect(twice.row === once.row, `seed ${seed} ${table}: ${JSON.stringify(row)}`).toBe(true);
          expect(twice.redactions.total, `seed ${seed} ${table}`).toBe(0);
        }
      }
    }
  });
});
