// Which end of a path search is the lighter (#659): exact while either end can be read whole, and no end counted much past
// the lighter one or the budget.
import { describe, expect, it } from "vitest";
import type { EntryPart } from "../../packages/storage/src/projector/graph-file-counts.js";
import type { PrepareOnce } from "../../packages/storage/src/projector/projector.js";
import { EndWeight, weighsLess } from "../../packages/storage/src/query/end-weight.js";
import { mulberry32 } from "../helpers/graph-world.js";

interface End {
  /** The parts of each node, and what is kept of it. */
  readonly nodes: ReadonlyArray<{ readonly parts: readonly EntryPart[]; readonly kept: number }>;
}

const prepare: PrepareOnce = () => {
  throw new Error("These ends read no table.");
};
const relations = (count: number): EntryPart[] => Array.from({ length: count }, () => ({ entries: 1, rows: 1 }));
const end = (parts: readonly EntryPart[], kept = 0): End => ({ nodes: [{ parts, kept }] });
const sum = (each: End, of: keyof EntryPart) =>
  each.nodes.reduce((total, { parts }) => total + parts.reduce((all, part) => all + part[of], 0), 0);

/** The answer of `weighsLess`, and how many parts it read of each end. */
function compare(a: End, b: End, most: number) {
  const read = [0, 0];
  const [weightOfA, weightOfB] = [a, b].map(({ nodes }, side) => {
    const parts = function* (id: string) {
      for (const part of nodes[Number(id)]!.parts) {
        read[side]! += 1;
        yield part;
      }
    };
    return new EndWeight(
      nodes.map((_, index) => String(index)),
      prepare,
      { parts, kept: (id) => nodes[Number(id)]!.kept },
    );
  });
  return { less: weighsLess(weightOfA!, weightOfB!, most), read };
}

describe("the lighter end", () => {
  it("is the one of fewer entries whenever either end can be read whole", () => {
    const random = mulberry32(659);
    const below = (count: number) => Math.floor(random() * count);
    const randomEnd = (): End => ({
      nodes: Array.from({ length: 1 + below(3) }, () => {
        const parts = Array.from({ length: below(12) }, () => ({ entries: below(3), rows: 1 }));
        const bulk = below(20);
        // What is kept says nothing here, so an answer that rests on it shows.
        return { parts: random() < 0.4 ? [{ entries: bulk, rows: bulk }, ...parts] : parts, kept: below(40) };
      }),
    });
    const seen = { exact: 0, equal: 0 };
    for (let pair = 0; pair < 20_000; pair += 1) {
      const [a, b, most] = [randomEnd(), randomEnd(), 1 + below(30)];
      if (sum(a, "rows") > most && sum(b, "rows") > most) continue;
      const [ofA, ofB] = [sum(a, "entries"), sum(b, "entries")];
      expect(compare(a, b, most).less, JSON.stringify({ a, b, most })).toBe(ofA < ofB);
      seen.exact += 1;
      if (ofA === ofB) seen.equal += 1;
    }
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(200);
  });

  it("is told by one relation past it, on either side", () => {
    for (const light of [0, 1, 7, 100]) {
      const [few, many] = [end(relations(light)), end(relations(5_000))];
      expect(compare(few, many, 1_000)).toEqual({ less: true, read: [light, light + 1] });
      const { less, read } = compare(many, few, 1_000);
      expect({ less, few: read[1] }).toEqual({ less: false, few: light });
      expect(read[0]).toBeLessThanOrEqual(light + 1);
    }
  });

  it("is told by what is kept where neither end can be read whole, after one relation past the budget", () => {
    const [few, many] = [end(relations(5_000), 5_000), end(relations(9_000), 9_000)];
    expect(compare(few, many, 1_000)).toEqual({ less: true, read: [1_001, 1_001] });
    expect(compare(many, few, 1_000)).toEqual({ less: false, read: [1_001, 1_001] });
  });

  it("is no lighter than what was counted of it, whatever is kept", () => {
    const [uncounted, project] = [end(relations(5_000), 0), end(relations(1_001))];
    expect(compare(uncounted, project, 1_000).less).toBe(false);
  });

  it("weighs the nodes not counted yet by what is kept of them", () => {
    const node = (count: number) => ({ parts: relations(count), kept: count });
    const [one, two] = [end(relations(5_000), 5_000), { nodes: [node(3_000), node(3_000)] }];
    expect(compare(one, two, 1_000)).toEqual({ less: true, read: [1_001, 1_001] });
    expect(compare(two, one, 1_000)).toEqual({ less: false, read: [1_001, 1_001] });
  });
});
