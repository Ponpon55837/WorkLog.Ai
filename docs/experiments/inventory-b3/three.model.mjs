// Three computers, one candidate request: the merge must not depend on who imports whom first. See requests.mjs.
import { report } from "./engine.mjs";
import { requestsModel } from "./requests.mjs";

const model = requestsModel("candidate", { machines: 3, ids: ["x"], strategies: ["newer-wins"] });
report(import.meta.url, model, { options: { depth: 6, ms: 30_000 }, wrong: ["noLevels", "noCompletion"] });
