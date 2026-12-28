/*
 * Which end of a path search is the lighter, told by counting both in turn: the end with the smaller count goes on, so
 * two ends of weights w < W are counted to w + 1 candidates each at most, whatever W is.
 */
import type { PrepareOnce } from "../prepared-statements.js";

export interface NodeSizes {
  /** The candidates that reading the node takes at least, in parts. */
  parts(nodeId: string): Iterable<number>;
  /** About their sum, by a seek. */
  kept(nodeId: string): number;
}

/** The end to count on, or none when the order is known or both ends weigh more than `most`. */
function endToCount(a: EndWeight, b: EndWeight, most: number): EndWeight | undefined {
  const [light, heavy] = b.counted < a.counted ? [b, a] : [a, b];
  if (light.counted > most) return undefined;
  if (!light.isWhole) return light;
  return heavy.isWhole || light.counted < heavy.counted ? undefined : heavy;
}

/**
 * Whether `a` weighs less than `b`: exact unless both weigh more than `most`, the budget. Neither can be read whole
 * then, so no more is counted and the estimates decide.
 */
export function weighsLess(a: EndWeight, b: EndWeight, most: number): boolean {
  for (let end = endToCount(a, b, most); end; end = endToCount(a, b, most)) end.countOn();
  return a.estimate() < b.estimate();
}

/** What the nodes at one end weigh, counted as far as `weighsLess` asked. */
export class EndWeight {
  public counted = 0;
  /** The node counted now, and what those before it weigh. */
  private place = 0;
  private before = 0;
  private parts: Iterator<number> | undefined;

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

  public countOn(): void {
    this.parts ??= this.sizes.parts(this.nodeIds[this.place]!)[Symbol.iterator]();
    const part = this.parts.next();
    if (!part.done) {
      this.counted += part.value;
      return;
    }
    this.parts = undefined;
    this.place += 1;
    this.before = this.counted;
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
