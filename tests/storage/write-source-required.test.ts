import { expectTypeOf, it } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

type Store = WorkIntelligenceStore;
/** How many arguments a call passes; an optional one makes it a union. */
type Taken<Method extends (...args: never[]) => unknown> = Parameters<Method>["length"];

// Checked by `pnpm typecheck`: who writes has no default, so an entry that leaves it out does not compile.
it("takes who writes from every entry that stores it", () => {
  expectTypeOf<Taken<Store["updateSessionVerification"]>>().toEqualTypeOf<3>();
  expectTypeOf<Taken<Store["linkSessions"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["saveSessionEdits"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["updateSessionWorkSummary"]>>().toEqualTypeOf<2>();
  expectTypeOf<Taken<Store["updateOutstandingItemStatus"]>>().toEqualTypeOf<3 | 4>();
  expectTypeOf<Taken<Store["recordKnowledge"]>>().toEqualTypeOf<2 | 3>();
  expectTypeOf<Taken<Store["updateKnowledge"]>>().toEqualTypeOf<2 | 3>();
});
