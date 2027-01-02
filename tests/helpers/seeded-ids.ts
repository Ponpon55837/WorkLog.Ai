import type * as Crypto from "node:crypto";

let random = Math.random;

/**
 * IDs decide ties, so a history made from a seed happens again only when its IDs come from the seed too. A test file
 * mocks `node:crypto` with `seededIds` (`vi.mock` is of the file that calls it) and says with `idsFrom` what draws them.
 */
export const seededIds = (crypto: typeof Crypto): typeof Crypto => ({
  ...crypto,
  randomUUID: () => {
    const hex = Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16)).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  },
});

export function idsFrom(draw: () => number): void {
  random = draw;
}
