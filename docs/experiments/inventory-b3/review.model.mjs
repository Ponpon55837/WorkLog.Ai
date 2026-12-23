// Design b3 for the review table; see requests.mjs for the rules and README.md for what each call stands for.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

report(import.meta.url, requestsModel("review"), { options: { depth: 5, ms: 30_000 }, wrong: ["noLevels","carryOpen"], repairs: [["finishOnDelete"]] });
