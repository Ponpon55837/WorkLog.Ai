// The repair this folder proposes for section 6: the import's tail archives at rank + 1 ms too, not at the clock.
import { chainModel } from "./chain.mjs";
import { report } from "./engine.mjs";

const model = (flags) => chainModel({ tailRank: true, ...flags });
report(import.meta.url, model, { options: { depth: 5, ms: 40_000 }, wrong: ["noTail", "upgradeNow"] });
