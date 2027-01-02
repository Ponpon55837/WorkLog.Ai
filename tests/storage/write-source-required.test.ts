import { expect, expectTypeOf, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

type Store = WorkIntelligenceStore;
/** How many arguments a call passes; an optional one makes it a union. */
type Taken<Method extends (...args: never[]) => unknown> = Parameters<Method>["length"];

// `pnpm typecheck` checks the types: an entry that leaves out who writes does not compile. The test checks the code: a
// function's `length` stops at its first parameter with a default, which TypeScript would call optional.
it("takes who writes from every entry that stores it", () => {
  expectTypeOf<Taken<Store["updateSessionVerification"]>>().toEqualTypeOf<3>();
  expectTypeOf<Taken<Store["linkSessions"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["saveSessionEdits"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["updateSessionWorkSummary"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["updateOutstandingItemStatus"]>>().toEqualTypeOf<3 | 4>();
  expectTypeOf<Taken<Store["recordKnowledge"]>>().toEqualTypeOf<2 | 3>();
  expectTypeOf<Taken<Store["updateKnowledge"]>>().toEqualTypeOf<2 | 3>();

  const taken = {
    updateSessionVerification: 3,
    linkSessions: 2,
    saveSessionEdits: 2,
    updateSessionWorkSummary: 2,
    updateOutstandingItemStatus: 4,
    recordKnowledge: 3,
    updateKnowledge: 3,
  } satisfies Partial<Record<keyof Store, number>>;
  const methods = Object.keys(taken) as Array<keyof typeof taken>;
  expect(Object.fromEntries(methods.map((name) => [name, WorkIntelligenceStore.prototype[name].length]))).toEqual(
    taken,
  );
});
