import { describe, expect, it } from "vitest";
import { reportPresentationStateSchema } from "../../packages/schema/src/index.js";
import { redactJsonText, redactText, redactValue } from "../../packages/storage/src/secret-redaction.js";
import { glueFragments, randomJsonValue, seededRandom } from "./fixtures/redaction-fragments.js";

// Fictional data only. Fixed seeds: a failure names the seed and the input, and replays.
const SEEDS = [1, 2, 3];
const CASES_PER_SEED = 4000;
const MAX_MARKER_LENGTH = "[REDACTED:connection_string_password]".length;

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

  it("masks a private key whose header and footer sit in different list entries without dropping entries", () => {
    const text = JSON.stringify({
      outcomes: ["header -----BEGIN PRIVATE KEY----- first"],
      scope: ["src"],
      decisions: [],
      verification: ["checked"],
      nextSteps: ["footer -----END PRIVATE KEY----- too"],
    });
    expect(JSON.parse(redactJsonText(text).value)).toEqual(JSON.parse(text));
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
