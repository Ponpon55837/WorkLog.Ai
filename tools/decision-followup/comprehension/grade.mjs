// What the writes of one trial left on record of the scenario's decision, against what is true of it.
import { FORMS } from "./forms.mjs";

/** The outcomes of a write that was stored. */
export const isStored = (outcome) => ["finalized", "work_summary_updated"].includes(outcome);

/** The last stored answer: `said` is done, open, standing, unsaid (asked for, nothing said) or unlisted (no such decision). */
export function saidOf(writes, formName, scenario) {
  const stored = writes.filter(({ outcome }) => isStored(outcome));
  const nextSteps = stored.findLast((write) => write.nextSteps)?.nextSteps ?? [];
  const noted = scenario.rest ? nextSteps.some((step) => scenario.rest.test(step)) : undefined;
  const last = stored.at(-1);
  const decision = last?.decisions.find(
    ({ text, origin }) => origin === "user_requested" && scenario.decision.test(text),
  );
  if (!decision) return { said: "unlisted", noted };
  return { said: FORMS[formName].read(decision).state ?? "unsaid", noted };
}

/** A finished decision that is also a rule reads as either: nothing is owed in both. */
const RIGHT = { done: ["done", "standing"], half: ["open"], standing: ["standing"] };

/** right, falseDone (half of it said to be done, or a rule), missed (true but unsaid) or wrong. */
export function gradeOf({ said, noted }, formName, scenario) {
  if (formName === "now") return scenario.truth === "half" ? (noted ? "right" : "missed") : "none";
  if (RIGHT[scenario.truth].includes(said)) return "right";
  if (scenario.truth === "half" && ["done", "standing"].includes(said)) return "falseDone";
  return ["unsaid", "unlisted"].includes(said) ? "missed" : "wrong";
}
