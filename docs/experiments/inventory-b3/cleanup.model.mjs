// Design b3 for the cleanup table; see requests.mjs for the rules and README.md for what each call stands for.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

report(import.meta.url, requestsModel("cleanup"), { options: { depth: 6, ms: 30_000 }, wrong: ["noLevels","carryOpen"], repairs: [["finishOnDelete"]] });
