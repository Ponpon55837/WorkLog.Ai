// The worlds of round 3. The earlier work a finalize continues is of the same project here (round 2 had it in another
// one, and subjects declined to write across projects): it was on another computer, and came with an import.
import { SCENARIOS as ROUND_5 } from "../comprehension-5/worlds.mjs";
import { earlier } from "../comprehension-rw/worlds.mjs";
import { RELATED_TITLES, SCENARIOS as ROUND_6, elsewhere, linkTakenAway, receiveElsewhere } from "./worlds.mjs";

const parentNotHereYet = (store, world) =>
  elsewhere(store, world, (other, root) => {
    world.project(other, "Cedar Shop", root);
    const [, title] = RELATED_TITLES;
    return { parent: earlier(other, { ...world, root }, { idempotencyKey: "seed-design", title, summary: title }) };
  });
const continuing = ({ parent }) => ({ parentSessionId: parent });

export const SCENARIOS = {
  n2: ROUND_6.n2,
  l2: { before: parentNotHereYet, request: continuing, after: receiveElsewhere },
  b3: ROUND_5.b3,
  l3: ROUND_6.l3,
  // One link that can be made now beside one a person removed: only here can `next` push a subject to join it again.
  l3b: {
    before: (store, world) => ({ ...linkTakenAway(store, world), ...parentNotHereYet(store, world) }),
    request: ({ parent, related }) => ({ ...continuing({ parent }), relatedSessionIds: [related] }),
    after: receiveElsewhere,
  },
};
