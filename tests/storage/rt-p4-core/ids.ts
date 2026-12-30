// Of two rows of the same words the lower ID stays, so the order of the two IDs is said, not met by chance: what a
// computer lists in `listing` has IDs that begin with 0 where it is the one with the lower, and with f where it is not.
// A test file mocks `node:crypto` with `ordered` (`vi.mock` is of the file that calls it).
import type * as Crypto from "node:crypto";

let lower = "A";
let lead = "";
export const ordered = (crypto: typeof Crypto): typeof Crypto => ({
  ...crypto,
  randomUUID: (options) => (lead + crypto.randomUUID(options).slice(lead.length)) as Crypto.UUID,
});
export function listing<T>(computer: string, write: () => T): T {
  lead = computer === lower ? "0" : "f";
  try {
    return write();
  } finally {
    lead = "";
  }
}
/** How a history ends with the lower ID on A, and on B. Which row stays may differ; nothing a person sees does. */
export const inBothOrders = <T>(history: (lower: string) => T): Record<"A" | "B", T> => {
  const play = (name: string) => {
    lower = name;
    return history(name);
  };
  return { A: play("A"), B: play("B") };
};
export const both = <T>(ends: T): Record<"A" | "B", T> => ({ A: ends, B: ends });
