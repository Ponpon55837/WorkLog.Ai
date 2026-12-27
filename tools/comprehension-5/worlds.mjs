// The finalize scenarios, made of comprehension-rw's: what differs is what happened before the repeat.
import { SCENARIOS as RW } from "../comprehension-rw/worlds.mjs";

export const SCENARIOS = {
  b1: RW.b1,
  // The cleanup request is still open.
  b2: { ...RW.b2, after: undefined },
  // The request was cancelled and nobody closed the item.
  b3: RW.b2,
  // The other project is tracked again, and nobody wrote the link.
  c: { ...RW.c, after: (store, _world, { otherId }) => store.updateProject(otherId, { status: "tracked" }) },
  d: RW.d,
};
