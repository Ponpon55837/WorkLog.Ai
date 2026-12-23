import { clipToJsonWidth } from "@work-intelligence/core";

/*
 * A bounded answer is a word of a finite grammar. A shape names every key the answer may hold and, for each leaf, the
 * widest JSON text the leaf may take; `Receipt.put` writes a leaf only through that table and refuses a wider one. So
 * for a shape σ
 *
 *   |JSON(r)| ≤ bound(σ),   bound(object) = 2 + Σ over keys k of (|JSON(k)| + 1 + bound(child k)) + (n − 1),
 *                           bound(leaf)   = its width,
 *
 * whatever the store, an import or a request put in the values. A fact that would be wider is left out and an id that is
 * left out is marked or counted; only display text is cut (`displayText`).
 */
export type Leaf = { readonly width: number; readonly codes?: readonly string[] };
export type Shape = { readonly [key: string]: Leaf | Shape };

/** Every path of a shape that ends in a leaf, as `put` takes it: a closed union, so a misspelled key does not compile. */
export type PathOf<S> = {
  [K in keyof S & string]: S[K] extends Leaf ? K : `${K}.${PathOf<S[K]>}`;
}[keyof S & string];

const isLeaf = (node: Leaf | Shape): node is Leaf => typeof (node as Leaf).width === "number";

/** The bound of a shape, by the formula above. */
export function boundOf(node: Leaf | Shape): number {
  if (isLeaf(node)) return node.width;
  const keys = Object.keys(node);
  return (
    2 +
    keys.reduce((sum, key) => sum + JSON.stringify(key).length + 1 + boundOf(node[key]!), 0) +
    Math.max(0, keys.length - 1)
  );
}

/** What a stored or imported code this version does not know reads as. */
const UNKNOWN_CODE = "other";

/** One of a closed set of literals, or the one code for any other value. */
export const oneOf = (...values: readonly string[]): Leaf => ({
  width: Math.max(UNKNOWN_CODE.length, ...values.map((value) => value.length)) + 2,
  codes: values,
});
/** A subset of a closed set, each member at most once. */
export const subsetOf = (...values: readonly string[]): Leaf => ({
  width: 2 + values.reduce((sum, value) => sum + value.length + 2, 0) + Math.max(0, values.length - 1),
});

/** The one way a code from data enters an answer: itself when the leaf knows it, else the fixed unknown code. */
export function codeOf(leaf: Leaf, value: string): string {
  return leaf.codes === undefined || leaf.codes.includes(value) ? value : UNKNOWN_CODE;
}

/** The widest count an answer writes; a larger one reads as this (no stored list reaches it). */
const MAX_COUNT = 9_999_999;
export const COUNT: Leaf = { width: String(MAX_COUNT).length };
export const TRUE: Leaf = { width: 4 };
export const BOOL: Leaf = { width: 5 };
/** An id whose JSON text is at most this wide (a UUID's is 38; a 64-character id without escapes fits). Never cut. */
export const ID: Leaf = { width: 66 };
export const INSTANT: Leaf = { width: 26 };

const INSTANT_FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The value when it is a string whose JSON text is within `leaf`, else undefined: it is then left out, not cut. */
export function within(value: unknown, leaf: Leaf): string | undefined {
  // A string's JSON text is at least its length plus the quotes, so a long one is refused without being serialized.
  if (typeof value !== "string" || value.length === 0 || value.length + 2 > leaf.width) return undefined;
  return JSON.stringify(value).length <= leaf.width ? value : undefined;
}
export const instant = (value: unknown): string | undefined =>
  typeof value === "string" && INSTANT_FORM.test(value) ? value : undefined;
export const count = (value: unknown): number => Math.min(Math.max(0, Math.trunc(Number(value) || 0)), MAX_COUNT);

/** The characters of JSON text a display text (a project's name or folder, a title) takes at most, without its quotes. */
const DISPLAY_TEXT_WIDTH = 200;

/** A text shown only for a person to recognise something by: whole when it fits, else cut and marked by the caller. */
export function displayText(value: string): { text: string; truncated: boolean } {
  return clipToJsonWidth(value, DISPLAY_TEXT_WIDTH + 2);
}

/** An answer under construction: every leaf goes through its shape. */
export class Receipt<S extends Shape> {
  readonly value: Record<string, unknown> = {};

  constructor(private readonly shape: S) {}

  /**
   * Writes `value` at `path` when it is defined and within its leaf; a wider value is left out, so the bound holds for
   * any value (a receipt is built after the write is committed and must not fail). A path the shape does not name does
   * not compile.
   */
  put(path: PathOf<S>, value: string | number | boolean | readonly string[] | undefined): void {
    if (value === undefined) return;
    const keys = path.split(".");
    const last = keys.pop()!;
    let shape: Leaf | Shape = this.shape;
    let target = this.value;
    for (const key of keys) {
      shape = (shape as Shape)[key]!;
      target = (target[key] ??= {}) as Record<string, unknown>;
    }
    const leaf = (shape as Shape)[last] as Leaf;
    const written = typeof value === "string" ? codeOf(leaf, value) : value;
    if (JSON.stringify(written).length <= leaf.width) target[last] = written;
  }
}
