// Design b3 for the candidate table; see requests.mjs for the rules and README.md for what each call stands for.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

report(import.meta.url, requestsModel("candidate"), { options: { depth: 6, ms: 30_000 }, wrong: ["noLevels","noCompletion","carryOpen","countInKey","keepCount"], repairs: [] });
