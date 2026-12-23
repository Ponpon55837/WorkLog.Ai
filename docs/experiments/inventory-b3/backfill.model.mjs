// Design b3 for the backfill table; see requests.mjs for the rules and README.md for what each call stands for.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

report(import.meta.url, requestsModel("backfill"), { options: { depth: 6, ms: 30_000 }, wrong: ["noLevels","carryOpen","noConsolidation"], repairs: [] });
