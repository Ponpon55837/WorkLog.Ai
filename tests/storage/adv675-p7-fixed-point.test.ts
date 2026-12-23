// adv-675 part 7 (ruling D-U): H0 = U, H(n+1) = H(n) ∪ Δ(n), where Δ(n) is what the content rules or the field's
// length limit hide in the text with H(n) hidden, mapped back to the text as given. The engine's result is that fixed
// point. Where it hides more than U, the two causes are told apart, one test each:
//   limit:   the field contract (the stored value fits) is why; each extra piece ends where the value ends;
//   content: a rule read a marker; each extra piece is a hit of a named round, in the offsets of the text as given.
// The oracle below follows the red team's rt-du probe (rt-675d) and shares no code with the engine but the content
// reading itself (E), which it is defined by.
// Run: ADV675_N=40000 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/adv675-p7-fixed-point.test.ts
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  maskedRanges,
  redactNewText,
  redactStoredText,
  redactText,
  redactUpdatedText,
  type AuthorizedSpan,
} from "../../packages/storage/src/secret-redaction.js";
import { glueFragments, seededRandom } from "../storage/fixtures/redaction-fragments.js";

type R = { start: number; end: number; kind: string };
const N = Number(process.env.ADV675_N ?? 3000);
const PB = "private_block";
const BEGIN = "-----BEGIN RSA PRIVATE KEY-----";
const END = "-----END RSA PRIVATE KEY-----";
const BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
const ACCESS = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
const SECRET = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");

function generated(random: () => number): string {
  const extra = [
    "<private>",
    "</private>",
    `${BEGIN}\n`,
    `\n${END}`,
    " ",
    "\n",
    `${ACCESS}\n${SECRET}`,
    "password=",
    "Authorization: Bearer ",
    BODY,
  ];
  let text = "";
  for (let part = 0; part < 4; part += 1) {
    text += glueFragments(random, 2);
    if (random() < 0.7) text += extra[Math.floor(random() * extra.length)]!;
  }
  if (random() < 0.5) {
    const a = Math.floor(random() * (text.length + 1));
    const b = Math.floor(random() * (text.length + 1));
    const [from, to] = a < b ? [a, b] : [b, a];
    text = `${text.slice(0, from)}<private>${text.slice(from, to)}</private>${text.slice(to)}`;
  }
  return text;
}
/**
 * A key, a short value, and a block whose closing tag lies inside something a rule hides as written (a bearer token
 * that runs on past the tag). U hides the block and that hit; only then does the key's rule read the short value and
 * the marker after it as one value. With the block alone hidden, the text after it kept the rule from reading so.
 */
function keyedBeforeBlock(random: () => number): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const key = pick(["password=", "?access_token= ", ".password=", "process.env.TOKEN = ", "&signature="]);
  const head = pick(["p4", ".", "=", "[12345678", "Shared", "x", ""]);
  const inside =
    pick(["ssw0rd ", "x\n?key=$(cmd)", "AccessSignature=,", "a b ", ""]) +
    pick(["Authorization: Bearer PuTTY-User", "Authorization: Bearer pwd#<", "Authorization: Bearer /home/user", "q"]);
  const tail = pick(["-Key-File-2:accessKey", "/private>", "5F6g7H8i9J0", " tail", ""]);
  return `${glueFragments(random, 1)} ${key}${head}<private>${inside}</private>${tail}`;
}
function merge(ranges: readonly R[]): R[] {
  const out: R[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (r.end <= r.start) continue;
    const last = out[out.length - 1];
    if (last && r.start < last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}
const chars = (ranges: readonly { start: number; end: number }[]) => {
  const out: Array<{ start: number; end: number }> = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else if (r.end > r.start) out.push({ start: r.start, end: r.end });
  }
  return out;
};
/** The text with each range replaced by its marker, and the map from its offsets back to the text as given. */
function hide(text: string, ranges: readonly R[]) {
  let y = "";
  let cursor = 0;
  const stands: Array<{ start: number; end: number; from: number; to: number }> = [];
  for (const r of ranges) {
    y += text.slice(cursor, r.start);
    const marker = `[REDACTED:${r.kind}]`;
    stands.push({ start: y.length, end: y.length + marker.length, from: r.start, to: r.end });
    y += marker;
    cursor = r.end;
  }
  y += text.slice(cursor);
  const back = (offset: number, end: boolean): number => {
    let shift = 0;
    for (const s of stands) {
      if (end ? offset <= s.start : offset < s.start) break;
      if (end ? offset <= s.end : offset < s.end) return end ? s.to : s.from;
      shift = s.to - s.end;
    }
    return offset + shift;
  };
  return { y, back };
}
/** E: what the content rules, and the limit when given, hide in a text; nothing is authorised. */
const E = (text: string, limit: number | undefined) =>
  maskedRanges(text, undefined, limit) as { value: string; ranges: R[] };
function unionOf(text: string, blocks: readonly { start: number; end: number }[], limit: number | undefined): R[] {
  const asWritten = E(text, limit).ranges;
  if (blocks.length === 0) return merge(asWritten);
  const B = merge(blocks.map((b) => ({ ...b, kind: PB })));
  const { y, back } = hide(text, B);
  const after = E(y, limit).ranges.map((r) => ({ start: back(r.start, false), end: back(r.end, true), kind: r.kind }));
  return merge([...B, ...asWritten, ...after]);
}
/** The ruling's iteration from U: the fixed point, and Δ(n) of every round that added something. */
function iterate(text: string, U: R[], limit: number | undefined) {
  let H = merge(U);
  const deltas: R[][] = [];
  for (let n = 0; n < 32; n += 1) {
    const { y, back } = hide(text, H);
    const hit = E(y, limit);
    if (hit.value === y) return { H, deltas, y };
    const delta = hit.ranges.map((r) => ({ start: back(r.start, false), end: back(r.end, true), kind: r.kind }));
    deltas.push(delta);
    H = merge([...H, ...delta]);
  }
  throw new Error("the oracle did not settle");
}

/** The counts, to the file ADV675_OUT names when it is set (one JSON line per survey). */
function report(name: string, counts: unknown): void {
  if (process.env.ADV675_OUT) appendFileSync(process.env.ADV675_OUT, `${JSON.stringify({ name, n: N, counts })}\n`);
}

function survey(limited: boolean) {
  const c = { inputs: 0, more: 0, notOracle: 0, notSuperset: 0, notFixed: 0, noSource: 0, overLimit: 0, notAtEnd: 0 };
  const samples: unknown[] = [];
  for (const seed of [31, 32, 33, 34]) {
    const random = seededRandom(seed);
    for (let i = 0; i < N; i += 1) {
      const text = !limited && i % 2 === 0 ? keyedBeforeBlock(random) : generated(random);
      if (text.includes("[REDACTED:")) continue;
      const cutAt = Math.floor(random() * (text.length + 1));
      const spans: AuthorizedSpan[] = [{ group: 1, start: random() < 0.6 ? 0 : cutAt, end: text.length }];
      const limit = limited ? 40 + Math.floor(random() * text.length) : undefined;
      c.inputs += 1;
      const now = maskedRanges(text, spans, limit);
      const U = unionOf(text, now.blocks, limit);
      const final = chars(now.ranges);
      if (!chars(U).every((u) => final.some((f) => f.start <= u.start && u.end <= f.end))) c.notSuperset += 1;
      if (JSON.stringify(final) === JSON.stringify(chars(U))) continue;
      c.more += 1;
      const oracle = iterate(text, U, limit);
      if (limit === undefined && JSON.stringify(final) !== JSON.stringify(chars(oracle.H))) {
        c.notOracle += 1;
        if (samples.length < 5) samples.push({ text, spans, limit, final, oracle: chars(oracle.H), value: now.value });
      }
      // Every piece hidden beyond U is covered by the hits of the rounds: nothing is hidden without a source.
      const sources = chars([...U, ...oracle.deltas.flat()]);
      const sourced = (f: { start: number; end: number }) => sources.some((s) => s.start <= f.start && f.end <= s.end);
      if (limit === undefined && !final.every(sourced)) c.noSource += 1;
      // Under a limit a piece no rule accounts for is the cut tail: it runs to the end of the value, and is the only one.
      if (limit !== undefined && !final.every((f) => sourced(f) || f.end === text.length)) c.notAtEnd += 1;
      // Reading the stored value again changes nothing, byte for byte.
      if (E(now.value, limit).value !== now.value) c.notFixed += 1;
      if (limit !== undefined) {
        if (now.value.length > limit && limit >= "[REDACTED:environment_secret]".length) c.overLimit += 1;
      }
    }
  }
  return { c, samples };
}

describe("D-U: where more than U is hidden, the cause is one of two", () => {
  it(
    "length limit: the stored value fits its field, holds U, and is the ruling's fixed point",
    { timeout: 900_000 },
    () => {
      const { c, samples } = survey(true);
      report("limit", c);
      expect(samples).toEqual([]);
      expect(c.more).toBeGreaterThan(0);
      expect({ ...c, inputs: 0, more: 0 }).toEqual({
        inputs: 0,
        more: 0,
        notOracle: 0,
        notSuperset: 0,
        notFixed: 0,
        noSource: 0,
        overLimit: 0,
        notAtEnd: 0,
      });
    },
  );

  it(
    "content hit: each extra piece is a rule's hit on a marker, in the offsets of the text as given; a re-read is byte-equal",
    { timeout: 900_000 },
    () => {
      const { c, samples } = survey(false);
      report("content", c);
      expect(samples).toEqual([]);
      expect(c.more).toBeGreaterThan(0);
      expect({ ...c, inputs: 0, more: 0 }).toEqual({
        inputs: 0,
        more: 0,
        notOracle: 0,
        notSuperset: 0,
        notFixed: 0,
        noSource: 0,
        overLimit: 0,
        notAtEnd: 0,
      });
      const text =
        ".password=p4<private>ssw0rdXsid=abc\n?key=$(cmd)Authorization: Bearer PuTTY-User</private>-Key-File-2:accessKey</private>";
      const now = maskedRanges(text, [{ group: 1, start: 0, end: text.length }]);
      expect(chars(unionOf(text, now.blocks, undefined))).toEqual([{ start: 10, end: 120 }]);
      expect(chars(now.ranges)).toEqual([{ start: 10, end: 120 }]);
      expect(now.value).toBe(".password=[REDACTED:environment_secret]");
      // One case by hand: U hides the block alone; with it hidden, the key's rule reads `p4` and the marker as one value.
      const chained =
        ".password=p4<private>ssw0rdXsid=abc\n?key=$(cmd)Authorization: Bearer PuTTY-User</private>-Key-File-2:accessKey<private>";
      const then = maskedRanges(chained, [{ group: 1, start: 0, end: chained.length }]);
      expect(chars(unionOf(chained, then.blocks, undefined))).toEqual([{ start: 12, end: 119 }]);
      expect(chars(then.ranges)).toEqual([{ start: 10, end: 119 }]);
      expect(then.value).toBe(".password=[REDACTED:environment_secret]");
    },
  );
});

// The number of passes a text needs grows with its length (each new marker's "[" ends a candidate on its left), so
// the fixed point cannot be had in a fixed number of passes. Every text settles, whatever its length; the cost of
// that is pinned in p8-worklist.test.ts.
describe("D-U: a text that repeats a token's prefix settles, however long it is", () => {
  it("a write stores what the rules find, and a read of it changes nothing", () => {
    for (const count of [10, 67, 400, 3200]) {
      const text = `Deploy log: ${"AIza-".repeat(count)} finished OK`;
      const whole = [{ group: 0, start: 0, end: text.length }];
      const settled = maskedRanges(text, whole).value;
      expect(settled).toMatch(/^Deploy log: \S* finished OK$/);
      expect(maskedRanges(settled, undefined).value).toBe(settled);
      for (const write of [redactNewText, redactUpdatedText]) expect(write(text).value).toBe(settled);
      for (const read of [redactStoredText, redactText]) {
        expect(read(text).value).toBe(settled);
        expect(read(settled).value).toBe(settled);
      }
    }
  });
});
