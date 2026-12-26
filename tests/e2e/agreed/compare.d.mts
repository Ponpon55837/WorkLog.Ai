export interface Difference {
  screen: string;
  kind: string;
  el: string;
  a?: unknown;
  p?: unknown;
}
export function compare(agreed: Measured, product: Measured): Difference[];
export type Measured = Record<string, unknown>;
