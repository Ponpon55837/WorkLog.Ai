// Design section 6 as written, with the import's tail as it is today; see chain.mjs.
import { chainModel } from "./chain.mjs";
import { report } from "./engine.mjs";

report(import.meta.url, chainModel, { options: { depth: 5, ms: 40_000 }, wrong: ["noUpgrade", "noTail"] });
