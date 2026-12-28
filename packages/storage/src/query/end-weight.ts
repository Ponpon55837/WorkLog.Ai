/*
 * Which end of a path search is the lighter, told by counting both in turn: the end with the smaller count goes on, so
 * two ends of weights w < W are counted to w + 1 parts each at most, whatever W is.
 */
import type { EntryPart } from "../projector/graph-file-counts.js";
import type { PrepareOnce } from "../projector/projector.js";

export interface NodeSizes {
  /** The entries a node weighs, in parts. Reading the node reads at least as many candidates as they have rows. */
  parts(nodeId: string): Iterable<EntryPart>;
  /** About its weight, by a seek. */
  kept(nodeId: string): number;
}

/** The end to count on, or none when the order is known or neither end can be read whole. */
function endToCount(a: EndWeight, b: EndWeight, most: number): EndWeight | undefined {
  if (a.isBeyond(most) && b.isBeyond(most)) return undefined;
  const [light, heavy] = b.counted < a.counted ? [b, a] : [a, b];
  if (light.isWhole) return heavy.isWhole || light.counted < heavy.counted ? undefined : heavy;
  return light.isBeyond(most) && !heavy.isWhole ? heavy : light;
}

/**
 * Whether `a` weighs less than `b`: exact unless reading either whole takes more than `most` candidates. More counting
 * would let neither be read whole then, so the estimates decide.
 */
export function weighsLess(a: EndWeight, b: EndWeight, most: number): boolean {
  for (let end = endToCount(a, b, most); end; end = endToCount(a, b, most)) end.countOn();
  return a.estimate() < b.estimate();
}

/** What the nodes at one end weigh, counted as far as `weighsLess` asked. */
export class EndWeight {
  /** The entries of the parts read. */
  public counted = 0;
  private partsRead = 0;
  private rows = 0;
  /** The node counted now, and what those before it weigh. */
  private place = 0;
  private before = 0;
  private parts: Iterator<EntryPart> | undefined;

  /** `prepare` is for `sizes` alone: a statement stays open between two parts. */
  public constructor(
    private readonly nodeIds: readonly string[],
    public readonly prepare: PrepareOnce,
    private readonly sizes: NodeSizes,
  ) {}

  /** Whether `counted` is the weight. */
  public get isWhole(): boolean {
    return this.place === this.nodeIds.length;
  }

  /**
   * Whether the nodes are known to take more than `most` candidates to read, and `most` parts told no exact weight: a
   * part can stand for many rows, and the few after it make the weight exact.
   */
  public isBeyond(most: number): boolean {
    return (this.isWhole ? this.rows : this.partsRead) > most;
  }

  public countOn(): void {
    this.parts ??= this.sizes.parts(this.nodeIds[this.place]!)[Symbol.iterator]();
    const part = this.parts.next();
    if (part.done) {
      this.parts = undefined;
      this.place += 1;
      this.before = this.counted;
      return;
    }
    this.counted += part.value.entries;
    this.rows += part.value.rows;
    // A count kept as 0 stands for no row.
    this.partsRead += Math.min(1, part.value.rows);
  }

  /** The weight; of a node not counted whole, what is kept of it, or its count where that is more. */
  public estimate(): number {
    const [current, ...later] = this.nodeIds.slice(this.place);
    if (current === undefined) return this.counted;
    const ofCurrent = Math.max(this.sizes.kept(current), this.counted - this.before);
    return later.reduce((sum, id) => sum + this.sizes.kept(id), this.before + ofCurrent);
  }

  public close(): void {
    this.parts?.return?.();
  }
}
