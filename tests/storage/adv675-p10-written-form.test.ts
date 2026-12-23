// adv-675 part 10 (item 3): what masking hides in a JSON document depends on the document's value, not on how its
// text spells that value. Written E for `redactJsonText`, c for the compact spelling `JSON.stringify` gives, and s for
// any other spelling of the same value (indented, every character as `\uXXXX`, `/` as `\/`):
//
//   parse(E(s(D))) = parse(E(c(D)))   and   E(s(D)) hides as many ranges of each kind as E(c(D)).
//
// A string E leaves alone keeps the spelling it came with. Synthetic data only.
import { describe, expect, it } from "vitest";
import {
  detectorReadings,
  redactJsonText,
  redactStoredValue,
  redactText,
} from "../../packages/storage/src/secret-redaction.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedForm } from "../../packages/storage/src/project-data-stored-lists.js";
import { randomJsonValue, seededRandom } from "../storage/fixtures/redaction-fragments.js";

const N = Number(process.env.ADV675_N ?? 1200);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** The same value with every string written one `\uXXXX` per code unit and `depth` spaces around the punctuation. */
function spelled(value: Json, unit: (code: number, char: string) => string, gap: string): string {
  const text = (string: string): string => {
    let out = '"';
    for (let index = 0; index < string.length; index += 1) out += unit(string.charCodeAt(index), string[index]!);
    return `${out}"`;
  };
  if (typeof value === "string") return text(value);
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${gap}${value.map((item) => spelled(item, unit, gap)).join(`${gap},${gap}`)}${gap}]`;
  return `{${gap}${Object.entries(value)
    .map(([key, item]) => `${text(key)}${gap}:${gap}${spelled(item, unit, gap)}`)
    .join(`${gap},${gap}`)}${gap}}`;
}
const hex = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;
const plain = (code: number, char: string): string => JSON.stringify(char).slice(1, -1);
const SPELLINGS: Array<{ name: string; write: (value: Json) => string }> = [
  { name: "indented by two spaces", write: (value) => JSON.stringify(value, null, 2) },
  { name: "indented by a tab", write: (value) => JSON.stringify(value, null, "\t") },
  {
    name: "twelve spaces and a line break around every sign",
    write: (value) => spelled(value, plain, `\n${" ".repeat(12)}`),
  },
  { name: "every character as \\uXXXX", write: (value) => spelled(value, hex, "") },
  {
    name: "/ as \\/",
    write: (value) => spelled(value, (code, char) => (char === "/" ? "\\/" : plain(code, char)), ""),
  },
  {
    name: "upper-case hex for some letters, spaces after the signs",
    write: (value) =>
      spelled(
        value,
        (code, char) => (/[aeT=:-]/.test(char) ? hex(code).toUpperCase().replace("\\U", "\\u") : plain(code, char)),
        " ",
      ),
  },
];

const KEY_BODY = "MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQC7";
const DOCUMENTS: Array<{ name: string; value: Json }> = [
  // Only the JSON text shows these: the key and its value, or the lines of one key, are separate strings.
  { name: "an authorization header as key and value", value: { authorization: "Bearer abc/def+ghi=jkl0123456" } },
  {
    name: "a private key, one line per string",
    value: ["-----BEGIN PRIVATE KEY-----", KEY_BODY, "-----END PRIVATE KEY-----", "after"],
  },
  {
    name: "a URL whose password runs into the next string",
    value: { a: "see x://u:passw0rd", b: "passw0rd@host.example/path" },
  },
  {
    name: "an access key and, in the next string, its secret",
    value: { deep: { deeper: { keys: ["AKIA" + "ABCDEFGHIJKLMNOP", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"] } } },
  },
  // One string holds these; the spelling of the string must not hide them either.
  { name: "a URL with a password", value: { note: "db at https://user:hunter2hunter2@db.example/x?y=1 today" } },
  { name: "a cookie header", value: { headers: { cookie: "sid=abc123def456; theme=dark" }, other: "a/b" } },
  {
    name: "a key the text scanner reads",
    value: { log: 'request {"password":"p4ssw0rd-p4ssw0rd"} sent', n: 9007199254740991 },
  },
];

describe("item 3: a JSON document is read in one spelling", () => {
  it("an import stores the same row whether its list is compacted before masking or after", () => {
    const entries = ["docs/a.md", `token=${"ya29.".repeat(4)}${"a".repeat(30)}`, "x://u:hunter2hunter2@host/a"];
    for (const list of [JSON.stringify(entries), JSON.stringify(entries, null, 2), SPELLINGS[3]!.write(entries)]) {
      const row = { applies_to_json: list };
      const maskedFirst = JSON.stringify(
        JSON.parse(redactRow("knowledge", row, redactArchitectureDiagramSource).row.applies_to_json as string),
      );
      expect(importedForm("knowledge", row).row.applies_to_json).toBe(maskedFirst);
      expect(maskedFirst).not.toContain("hunter2");
    }
  });

  it.each(DOCUMENTS)("$name: every spelling hides what the compact one hides", ({ value }) => {
    const compact = redactJsonText(JSON.stringify(value));
    expect(compact.redactions.total).toBeGreaterThan(0);
    // The same stream masks a value that is being written, so the stored text and the written value agree.
    expect(JSON.parse(compact.value)).toEqual(redactStoredValue(value).value);
    for (const spelling of SPELLINGS) {
      const written = spelling.write(value);
      expect(JSON.parse(written), spelling.name).toEqual(JSON.parse(JSON.stringify(value)));
      const masked = redactJsonText(written);
      expect(JSON.parse(masked.value), spelling.name).toEqual(JSON.parse(compact.value));
      expect(masked.redactions, spelling.name).toEqual(compact.redactions);
      // A fixed point in its own spelling too.
      expect(redactJsonText(masked.value).value, spelling.name).toBe(masked.value);
    }
  });

  it("random documents: every spelling hides what the compact one hides", () => {
    const random = seededRandom(1010);
    for (let i = 0; i < N; i += 1) {
      const value = randomJsonValue(random) as Json;
      const compact = redactJsonText(JSON.stringify(value));
      const spelling = SPELLINGS[i % SPELLINGS.length]!;
      const written = spelling.write(value);
      const masked = redactJsonText(written);
      const context = JSON.stringify({ seed: 1010, i, spelling: spelling.name, written: written.slice(0, 300) });
      expect(JSON.parse(masked.value), context).toEqual(JSON.parse(compact.value));
      expect(masked.redactions, context).toEqual(compact.redactions);
    }
  });

  it("a string that is not changed, and the spacing, stay as they were written", () => {
    const written =
      String.raw`{ "path" : "a\/b\u0041" ,` + "\n" + String.raw`  "authorization" : "Bearer abc\/def+ghi=jkl0123456" }`;
    expect(redactJsonText(written).value).toBe(
      String.raw`{ "path" : "a\/b\u0041" ,` + "\n" + `  "authorization" : "Bearer [REDACTED:environment_secret]" }`,
    );
  });
});

// The engine reads a detector with an unbounded repeat on a failing path only once that detector's wording has been
// seen, and does not look for the wording again after a later pass: hiding only puts markers where text was. That
// holds while no marker completes a wording, so every marker the table can write is tried here between the two
// halves of each wording, cut at every place.
describe("item 3: a marker completes none of the wordings a first reading looks for", () => {
  const kinds = [...new Set([...detectorReadings().map((reading) => reading.kind), "private_block"])];
  const WORDINGS = [
    { wording: "aws_secret_access_key", tail: "=wJalrXUtnFEMIxK7MDENGxbPxRfiCYEXAMPLEKEY ", writes: "aws_secret_key" },
    { wording: "x://", tail: "u:passw0rdpassw0rd@host.example ", writes: "connection_string_password" },
    { wording: "eyJ", tail: "0123456789.0123456789.0123456789 ", writes: "jwt" },
    { wording: "api_key", tail: "=abcdefgh12345678 ", writes: "environment_secret" },
    { wording: "apikey", tail: ": abcdefgh12345678 ", writes: "environment_secret" },
    { wording: "secret", tail: "=abcdefgh12345678 ", writes: "environment_secret" },
    { wording: "token", tail: "=abcdefgh12345678 ", writes: "environment_secret" },
    { wording: "password", tail: "=abcdefgh12345678 ", writes: "environment_secret" },
  ];
  /** How many markers of one kind a text holds. */
  const count = (text: string, kind: string): number => text.split(`[REDACTED:${kind}]`).length - 1;

  it("covers every detector that is read that way", () => {
    const literals = detectorReadings()
      .filter((reading) => reading.unbounded)
      .map((reading) => reading.literal);
    expect(literals).toEqual([
      "aws_secret_access_key",
      ":\\/\\/",
      ":\\/\\/",
      "eyJ",
      "api[_-]?key|secret|token|password",
    ]);
  });

  it.each(WORDINGS)("$wording", ({ wording, tail, writes }) => {
    // With the wording whole the rule takes the tail and writes its own kind of marker.
    expect(count(redactText(` ${wording}${tail}`).value, writes)).toBe(1);
    for (const kind of kinds) {
      const marker = `[REDACTED:${kind}]`;
      for (let cut = 0; cut <= wording.length; cut += 1) {
        const text = ` ${wording.slice(0, cut)}${marker}${wording.slice(cut)}${cut === wording.length ? "" : tail}`;
        // Cut at either end the wording is whole and outside the marker; everywhere else the marker lies inside it,
        // and the rule writes nothing (another rule may: the keyed scanner reads `…ws_secret_access_key=` as a key).
        if (cut === 0 || cut === wording.length) continue;
        expect(count(redactText(text).value, writes), text).toBe(count(text, writes));
      }
      // The marker alone, followed by what would be the rest of a setting.
      for (const rest of ["=abcdefgh12345678 ", ": abcdefgh12345678 ", "//u:passw0rdpassw0rd@host.example "]) {
        const text = ` ${marker}${rest}`;
        expect(count(redactText(text).value, writes), text).toBe(count(text, writes));
      }
    }
  });
});
