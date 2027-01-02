// Over the work ceiling every string becomes one marker, except a name that settling only passes over:
// `stays = named ∧ (closed ∨ K)`, `K(s)` = without its markers, `s` is fewer than 40 of `[A-Za-z0-9_-]` and none of them
// follows a marker, and `closed` is an enum value or a time of the column's shape. Synthetic data only; credential shapes are put together at run time.
//
// Larger sample: MASK_NAMES_N=20000 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/mask-settled-names.test.ts
import { afterEach, describe, expect, it } from "vitest";
import {
  ONE_MARKER,
  detectorMatches,
  detectorReadings,
  maskingWork,
  redactJsonText,
  redactValue,
} from "../../packages/storage/src/secret-redaction.js";
import { storedShape } from "../../packages/storage/src/stored-json-shapes.js";
import {
  reportPresentationStateSchema,
  storedAgentReviewPagesSchema,
  storedAgentReviewResultsSchema,
  storedKnowledgePageSectionsSchema,
  storedKnowledgeReviewSchema,
  storedKnowledgeSnapshotSchema,
  storedReportBlocksSchema,
  verificationSchema,
  workSummarySectionsSchema,
} from "../../packages/schema/src/index.js";
import { glueFragments, seededRandom } from "./fixtures/redaction-fragments.js";

const N = Number(process.env.MASK_NAMES_N ?? 600);
const PREFIX = ["AI", "za-"].join("");
const CLOSED = "[REDACTED:environment_secret]";
const SECTIONS = () => storedShape("knowledge_pages", "sections_json")!;
const USER = ["x://", "u:hunter2secret"].join("");
/** A value that only the last of many passes reads as a secret key, which lets a name before it see the `@` after. */
const LATE = `${["aws_secret_", "access_key"].join("")}=${"Ab/".repeat(13)}+${PREFIX.repeat(12_000)}`;

afterEach(() => {
  maskingWork.allowance = undefined;
});

const under = <T>(allowance: number, run: () => T): T => {
  maskingWork.allowance = allowance;
  try {
    return run();
  } finally {
    maskingWork.allowance = undefined;
  }
};
/** `run` with one unit less than it takes, so that the document is settled once, at its end. */
const settledOnce = <T>(run: () => T): T => {
  maskingWork.spent = 0;
  under(Infinity, run);
  const spent = maskingWork.spent;
  maskingWork.settled = 0;
  const result = under(spent - 1, run);
  expect(maskingWork.settled).toBe(1);
  return result;
};
/** A credential, so that there is work to run out of. */
const KEY = `AIza${"Zq9Wm4Xk7T".repeat(4)}`;
/** Every string of a JSON text in order, repeated keys included. */
const stringsOf = (json: string): string[] =>
  [...json.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(([quoted]) => JSON.parse(quoted) as string);

describe("a name settling passes over", () => {
  it("is not a key that holds a credential the exact result would hide", () => {
    maskingWork.settled = 0;
    const { value } = redactJsonText(JSON.stringify({ [USER]: LATE, z: "@host" }));
    expect(maskingWork.settled).toBe(1);
    expect(value).not.toContain("hunter2secret");
    expect(redactJsonText(value).value).toBe(value);
  });

  it("is not a key with text after a marker, which a neighbour's rule can hide", () => {
    for (const key of [`${["AK", "IA"].join("")}1234567890ABCDEF_hunter2secret`, "[REDACTED:jwt]hunter2secret"]) {
      maskingWork.settled = 0;
      const { value } = redactJsonText(JSON.stringify({ url: "https://example.com", [key]: LATE, z: "@host" }));
      expect(maskingWork.settled).toBe(1);
      expect(value).not.toContain("hunter2secret");
      expect(redactJsonText(value).value).toBe(value);
    }
  });

  it("is not free text a shape calls a name, such as a section heading", () => {
    maskingWork.settled = 0;
    const sections = [{ heading: USER, body: LATE, note: "@host" }];
    const { value } = redactValue(sections, SECTIONS());
    expect(maskingWork.settled).toBe(1);
    expect(JSON.stringify(value)).not.toContain("hunter2secret");
  });

  it("keeps the fixed keys, the enum values, the times and the ids of a document", () => {
    const time = "2026-12-01T08:30:00.000+08:00";
    const id = "0f8c2a7e-4b1d-4c3a-9a6e-1d2f3b4c5d6e";
    const sections = [{ heading: "Overview", body: `${KEY} words`, sourceSessionIds: [id], sourcedThrough: time }];
    expect(settledOnce(() => redactValue(sections, SECTIONS())).value).toEqual([
      { heading: "Overview", body: CLOSED, sourceSessionIds: [id], sourcedThrough: time },
    ]);
    const verification = { status: "not_run", summary: `${KEY} words`, gaps: ["Fictional gap."] };
    const shape = storedShape("sessions", "verification_json");
    expect(settledOnce(() => redactValue(verification, shape)).value).toEqual({
      status: "not_run",
      summary: CLOSED,
      gaps: [CLOSED],
    });
    const summary = { outcomes: [`${KEY} words`], scope: [], decisions: ["c d"], verification: [], nextSteps: ["e f"] };
    expect(settledOnce(() => redactJsonText(JSON.stringify(summary))).value).toBe(
      JSON.stringify({ outcomes: [CLOSED], scope: [], decisions: [CLOSED], verification: [], nextSteps: [CLOSED] }),
    );
  });

  it("is shorter than the shortest secret a rule knows by its length alone", () => {
    // The two rules that take a bare secret of exactly that length.
    const long = "Zq9Wm4Xk7T".repeat(4);
    for (const [rule, lead] of [
      [11, `${["aws_secret_", "access_key"].join("")}=`],
      [12, "[REDACTED:aws_access_key] "],
    ] as const) {
      expect(detectorMatches(rule, lead + long)[0]?.range, `${rule}`).toBeDefined();
      expect(detectorMatches(rule, lead + long.slice(1))[0]?.range, `${rule}`).toBeUndefined();
    }
    const written = JSON.stringify({ note: `${KEY} words`, [long]: 1, [long.slice(1)]: 2 });
    expect(settledOnce(() => redactJsonText(written)).value).toBe(
      JSON.stringify({ note: CLOSED, [CLOSED]: 1, [long.slice(1)]: 2 }),
    );
  });
});

describe(`names among other strings, ${N} random documents`, () => {
  const random = seededRandom(39);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const PLAIN = ["note", "_", "-", "id", "Zq9Wm4Xk7T".repeat(4), "Zq9Wm4Xk7T".repeat(4).slice(1), "[REDACTED:jwt]"];
  const BARE = [`sk_live_${"Zq9Wm4Xk7Tp2aB3dEf"}`, `-sk_live_${"Zq9Wm4Xk7Tp2aB3dEf"}`, `AIza${"Zq9Wm4Xk7T".repeat(4)}`];
  const name = () =>
    random() < 0.5
      ? Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick([...PLAIN, ...BARE])).join("")
      : glueFragments(random, 6);
  const documents = Array.from({ length: N }, () => {
    const record: Record<string, unknown> = {};
    for (let i = Math.floor(random() * 4); i >= 0; i -= 1) record[name()] = glueFragments(random, 8);
    return JSON.stringify(random() < 0.3 ? [record, glueFragments(random, 8)] : record);
  });
  /** K on the string as sent. */
  const isFieldName = (value: string) => /^[A-Za-z0-9_-]{0,39}$/.test(value.replace(/\[REDACTED:[a-z_]+\]/g, ""));
  const keysIn = (json: string): boolean[] =>
    [...json.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].map((match) => match[1] !== undefined);

  it("reads a key that looks like a field name the same alone as in its document", () => {
    let checked = 0;
    for (const document of documents) {
      const before = stringsOf(document);
      const after = stringsOf(under(Infinity, () => redactJsonText(document)).value);
      keysIn(document).forEach((isKey, at) => {
        if (!isKey || !isFieldName(before[at]!)) return;
        checked += 1;
        expect(after[at], document).toBe(under(Infinity, () => redactValue(before[at]!)).value);
      });
    }
    expect(checked).toBeGreaterThan(N / 2);
  });

  it.each([0, 3_000, 10_000])(
    "settles under %i units to the exact result of the names it keeps and one marker for every other string",
    (allowance) => {
      let settled = 0;
      for (const document of documents) {
        maskingWork.settled = 0;
        const settledText = under(allowance, () => redactJsonText(document)).value;
        if (maskingWork.settled !== 1) continue;
        settled += 1;
        const [before, after] = [stringsOf(document), stringsOf(settledText)];
        const exact = stringsOf(under(Infinity, () => redactJsonText(document)).value);
        keysIn(document).forEach((isKey, at) => {
          const kept = isKey && isFieldName(before[at]!) && !/\][^[]/.test(exact[at]!);
          if (kept) expect(after[at], document).toBe(exact[at]);
          else expect(after[at] === "" || ONE_MARKER.test(after[at]!), `${document} ${after[at]}`).toBe(true);
        });
        expect(under(allowance, () => redactJsonText(settledText)).value, document).toBe(settledText);
        expect(under(Infinity, () => redactJsonText(settledText)).value, document).toBe(settledText);
      }
      expect(settled).toBeGreaterThan(N / 20);
    },
  );
});

describe("what the condition rests on", () => {
  it("is the list of rules whose match can take in the quote between two strings", () => {
    // A rule added to this list must be read again for what it can find in a name of `[A-Za-z0-9_-]`.
    expect(detectorReadings().flatMap((reading, index) => (reading.takesQuote ? [index + 1] : []))).toEqual([
      1, 2, 12, 13, 14, 15, 18, 19, 20, 23,
    ]);
  });

  it("holds for every fixed key and enum value of the stored shapes: a field name that no rule's wording is in", () => {
    const words = new Set<string>();
    const walk = (schema: unknown): void => {
      const def = (schema as { def: Record<string, unknown> }).def;
      if (def.shape) {
        for (const [key, child] of Object.entries(def.shape as Record<string, unknown>)) {
          words.add(key);
          walk(child);
        }
      }
      for (const inner of [def.innerType, def.element, def.in]) if (inner) walk(inner);
      for (const option of (def.options as unknown[] | undefined) ?? []) walk(option);
      for (const value of Object.values((def.entries as Record<string, string> | undefined) ?? {})) words.add(value);
      for (const value of (def.values as unknown[] | undefined) ?? []) if (typeof value === "string") words.add(value);
    };
    for (const schema of [
      reportPresentationStateSchema,
      storedAgentReviewPagesSchema,
      storedAgentReviewResultsSchema,
      storedKnowledgePageSectionsSchema,
      storedKnowledgeReviewSchema,
      storedKnowledgeSnapshotSchema,
      storedReportBlocksSchema,
      verificationSchema,
      workSummarySectionsSchema,
    ]) {
      walk(schema);
    }
    expect(words.size).toBeGreaterThan(50);
    const literals = detectorReadings().map((reading) => new RegExp(reading.literal, "i"));
    for (const word of words) {
      expect(/^[A-Za-z0-9_-]{1,39}$/.test(word), word).toBe(true);
      expect(
        literals.filter((literal) => literal.test(word)),
        word,
      ).toEqual([]);
    }
  });
});
