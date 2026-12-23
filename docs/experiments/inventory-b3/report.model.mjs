// Design b3 for the report table; see requests.mjs for the rules and README.md for what each call stands for.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

report(import.meta.url, requestsModel("report"), { options: { depth: 5, ms: 30_000 }, wrong: ["noLevels","noCompletion"], repairs: [["retryIdFromRequest"]] });
