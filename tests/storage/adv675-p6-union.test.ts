// adv-675 part 6: the hidden ranges are exactly U = H_E(N) ∪ B ∪ π(H_E(mask_B(N))), B ⊆ A, and E(Y) = Y.
// Run from the repository root: ADV675_N=20000 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/adv675-p6-union.test.ts
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { maskedRanges, type AuthorizedSpan } from "../../packages/storage/src/secret-redaction.js";
import { glueFragments, seededRandom } from "../storage/fixtures/redaction-fragments.js";

type Range = { start: number; end: number };
const N = Number(process.env.ADV675_N ?? 2000);
const MARKER = "[REDACTED:private_block]";
const BEGIN = "-----BEGIN RSA PRIVATE KEY-----";
const END = "-----END RSA PRIVATE KEY-----";
const ACCESS = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
const SECRET = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
const BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";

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
/** Sorted, with overlapping and touching ranges joined: the set of characters, whatever the pieces were. */
function joined(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (range.end <= range.start) continue;
    const last = out[out.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else out.push({ start: range.start, end: range.end });
  }
  return out;
}
/** Outermost pairs of the tags lying whole inside one interval, by a stack; an independent reading. */
function blocksOf(text: string, spans: readonly AuthorizedSpan[]): Range[] {
  const blocks: Range[] = [];
  const groups = new Map<number, AuthorizedSpan[]>();
  for (const span of spans) groups.set(span.group, [...(groups.get(span.group) ?? []), span]);
  for (const group of groups.values()) {
    const opens: number[] = [];
    for (const span of group) {
      for (const match of text.matchAll(/<(\/?)private>/gi)) {
        const end = match.index + match[0].length;
        if (match.index < span.start || end > span.end) continue;
        if (match[1] !== "/") opens.push(match.index);
        else if (opens.length > 0) {
          const start = opens.pop()!;
          if (opens.length === 0) blocks.push({ start, end });
        }
      }
    }
    // An opening tag left open closes nothing; pairs inside it are still pairs.
    if (opens.length > 0) {
      blocks.length = 0;
      const stack: number[] = [];
      const pairs: Range[] = [];
      for (const span of group) {
        for (const match of text.matchAll(/<(\/?)private>/gi)) {
          const end = match.index + match[0].length;
          if (match.index < span.start || end > span.end) continue;
          if (match[1] !== "/") stack.push(match.index);
          else if (stack.length > 0) pairs.push({ start: stack.pop()!, end });
        }
      }
      return joinedNested(pairs);
    }
  }
  return joinedNested(blocks);
}
function joinedNested(pairs: readonly Range[]): Range[] {
  const sorted = [...pairs].sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const pair of sorted) if (!out.length || pair.start >= out[out.length - 1]!.end) out.push(pair);
  return out;
}
function expectedUnion(text: string, blocks: readonly Range[], limit: number | undefined): Range[] {
  const asWritten = maskedRanges(text, undefined, limit).ranges;
  if (blocks.length === 0) return joined(asWritten);
  let hidden = "";
  let cursor = 0;
  const stands: Array<{ start: number; end: number; from: number; to: number }> = [];
  for (const block of blocks) {
    hidden += text.slice(cursor, block.start);
    stands.push({ start: hidden.length, end: hidden.length + MARKER.length, from: block.start, to: block.end });
    hidden += MARKER;
    cursor = block.end;
  }
  hidden += text.slice(cursor);
  const back = (offset: number, end: boolean): number => {
    let shift = 0;
    for (const stand of stands) {
      if (end ? offset <= stand.start : offset < stand.start) break;
      if (end ? offset <= stand.end : offset < stand.end) return end ? stand.to : stand.from;
      shift = stand.to - stand.end;
    }
    return offset + shift;
  };
  const afterBlocks = maskedRanges(hidden, undefined, limit).ranges.map((range) => ({
    start: back(range.start, false),
    end: back(range.end, true),
  }));
  return joined([...asWritten, ...blocks, ...afterBlocks]);
}

// The time allowed grows with the number of inputs asked for (ADV675_N).
it(
  "B ⊆ A, nothing of U is left out, E(Y) = Y, and more than U is hidden only where U is no fixed point",
  { timeout: 600_000 },
  () => {
    const counts = {
      inputs: 0,
      withBlocks: 0,
      blocksDiffer: 0,
      outsideA: 0,
      notU: 0,
      more: 0,
      less: 0,
      notFixed: 0,
      limited: 0,
      notUNoLimit: 0,
      notSuperset: 0,
      unexplained: 0,
    };
    const samples: Record<string, unknown[]> = { notU: [], notFixed: [], blocksDiffer: [] };
    for (const seed of [11, 12, 13, 14]) {
      const random = seededRandom(seed);
      for (let index = 0; index < N; index += 1) {
        const text = generated(random);
        if (text.includes("[REDACTED:")) continue;
        const whole = random() < 0.6;
        const cutAt = Math.floor(random() * (text.length + 1));
        const spans: AuthorizedSpan[] = whole
          ? [{ group: 1, start: 0, end: text.length }]
          : [{ group: 1, start: cutAt, end: text.length }];
        const limit = random() < 0.2 ? 40 + Math.floor(random() * text.length) : undefined;
        if (limit !== undefined) counts.limited += 1;
        counts.inputs += 1;
        const now = maskedRanges(text, spans, limit);
        const blocks = blocksOf(text, spans);
        if (blocks.length > 0) counts.withBlocks += 1;
        if (JSON.stringify(joined(now.blocks)) !== JSON.stringify(joined(blocks))) {
          counts.blocksDiffer += 1;
          if (samples.blocksDiffer!.length < 5)
            samples.blocksDiffer!.push({ text, spans, engine: now.blocks, expected: blocks });
        }
        if (now.blocks.some((block) => !spans.some((span) => span.start <= block.start && block.end <= span.end)))
          counts.outsideA += 1;
        const union = expectedUnion(text, blocks, limit);
        const final = joined(now.ranges);
        if (JSON.stringify(final) !== JSON.stringify(union)) {
          counts.notU += 1;
          if (limit === undefined) {
            counts.notUNoLimit += 1;
            // Hiding more than U is allowed only where U is not a fixed point: the content rules, reading the text
            // with exactly U hidden, hide more (a marker now touches what a rule reads as one value).
            // The markers carry their kinds, which some rules read (the line after an AWS key id marker is its secret):
            // each range of U takes the kind of the marker the engine made over it, or every kind the result holds.
            const made = [...now.value.matchAll(/\[REDACTED:([a-z_]+)\]/g)].map((match) => match[1]!);
            const kindsOf = (pick: (range: Range) => string) => {
              let y0 = "";
              let cursor = 0;
              for (const range of union) {
                y0 += `${text.slice(cursor, range.start)}[REDACTED:${pick(range)}]`;
                cursor = range.end;
              }
              return y0 + text.slice(cursor);
            };
            const candidates = [...new Set(["private_block", ...made])].map((kind) => kindsOf(() => kind));
            if (made.length === now.ranges.length) {
              candidates.push(
                kindsOf((range) => made[now.ranges.findIndex((hit) => hit.end > range.start)] ?? "private_block"),
              );
            }
            if (candidates.every((y0) => maskedRanges(y0, undefined, undefined).value === y0)) counts.unexplained += 1;
          }
          // D-U: under a length limit the result may hide more than U (the limit cuts the masked text again), never less.
          if (!union.every((u) => final.some((f) => f.start <= u.start && u.end <= f.end))) counts.notSuperset += 1;
          const size = (ranges: Range[]) => ranges.reduce((sum, range) => sum + range.end - range.start, 0);
          if (size(final) > size(union)) counts.more += 1;
          else counts.less += 1;
          if (samples.notU!.length < 12 || limit === undefined)
            samples.notU!.push({ text, spans, limit, union, final, value: now.value });
        }
        const again = maskedRanges(now.value, undefined, limit).value;
        if (again !== now.value) {
          counts.notFixed += 1;
          if (samples.notFixed!.length < 12) samples.notFixed!.push({ text, spans, limit, value: now.value, again });
        }
      }
    }
    console.log(JSON.stringify(counts));
    if (process.env.ADV675_OUT) writeFileSync(process.env.ADV675_OUT, JSON.stringify({ counts, samples }, null, 1));
    expect(counts.withBlocks).toBeGreaterThan(counts.inputs / 50);
    expect({
      blocksDiffer: counts.blocksDiffer,
      outsideA: counts.outsideA,
      unexplained: counts.unexplained,
      less: counts.less,
      notSuperset: counts.notSuperset,
      notFixed: counts.notFixed,
    }).toEqual({ blocksDiffer: 0, outsideA: 0, unexplained: 0, less: 0, notSuperset: 0, notFixed: 0 });
  },
);
