// The ways to ask, at the save, whether a decision the user asked for is carried out: what each adds to the contract, what it
// takes for a value, and what that value says of the decision.

const ONLY = "user_requested only, required there.";
const index = { type: "integer", minimum: 0 };
const nextStepIndexes = { type: "array", items: index, minItems: 1, maxItems: 20 };

const ADVISED = {
  fields: {
    carried: {
      type: "string",
      enum: ["here", "standing"],
      description: `${ONLY} Unless followUps is given. here: every place it applies to is done and verified in this work. standing: a lasting rule, never finished.`,
    },
    followUps: {
      ...nextStepIndexes,
      description:
        "user_requested only, instead of carried: something is left; the indexes of the nextSteps entries that say what.",
    },
  },
  prose:
    "A user_requested decision also says what became of it: followUps (indexes into nextSteps, one entry per place still to do) or carried (here: all of it done and verified in this work; standing: a lasting rule). A place the user asked for that is not done is a nextStep, not a scope exclusion.",
  read({ carried, followUps }) {
    if (Array.isArray(followUps)) return { state: "open", left: followUps };
    return { state: { here: "done", standing: "standing" }[carried] };
  },
};

const RULE = {
  type: "boolean",
  const: true,
  description: "Beside it, never instead of it: the decision also governs later work.",
};
const RULE_PROSE =
  "rule: true is added when it also governs later work, and never replaces saying what is left. A place the user asked for that is not done is a nextStep, not a scope exclusion.";

const PLACES = {
  type: "array",
  maxItems: 20,
  items: {
    type: "object",
    properties: { place: { type: "string", minLength: 1, maxLength: 200 }, nextStep: index },
    required: ["place"],
    additionalProperties: false,
  },
};

export const FORMS = {
  /** What the product asks today. */
  now: { fields: {}, prose: "", read: () => ({}) },
  /** Only whether it is done. */
  done: {
    fields: {
      done: {
        type: "string",
        enum: ["yes", "no", "standing"],
        description: `${ONLY} Is the decision carried out? standing: a lasting rule, never finished.`,
      },
    },
    prose:
      "A user_requested decision also says whether it is done: yes, no (say what is left in nextSteps) or standing (a lasting rule).",
    read: ({ done }) => ({ state: { yes: "done", no: "open", standing: "standing" }[done] }),
  },
  /** The adviser's: where the rest is, or that there is none. */
  advised: ADVISED,
  /** Every place the decision applies to, each with where it stands. */
  places: {
    fields: {
      places: {
        ...PLACES,
        minItems: 1,
        description: `${ONLY} Unless standing. Every place the decision applies to, not only those this work changed: search the project for them. nextStep: the index of the nextSteps entry for a place still to do; without it the place is done and verified.`,
      },
      standing: { type: "boolean", const: true, description: "Instead of places: a lasting rule, never finished." },
    },
    prose:
      "A user_requested decision also lists places: every place it applies to, found by searching the project, each one done or with the nextStep that is left for it; or standing: true for a lasting rule. A place the user asked for that is not done is a nextStep, not a scope exclusion.",
    read({ places, standing }) {
      if (standing) return { state: "standing" };
      if (!Array.isArray(places)) return {};
      const left = places.flatMap(({ nextStep }) => (nextStep === undefined ? [] : [nextStep]));
      return left.length ? { state: "open", left } : { state: "done" };
    },
  },
  /** The adviser's, and the receipt reads back each decision said to be done. */
  readback: { ...ADVISED, readsBack: true },
  /** What is still to do in the whole project; being a rule is said beside it and never instead of it. */
  left: {
    fields: {
      stillToDo: {
        type: "array",
        items: index,
        maxItems: 20,
        description: `${ONLY} The indexes of the nextSteps entries for every place the decision covers that is not done yet, in the whole project, not only in this work. [] only when nothing is left anywhere.`,
      },
      rule: RULE,
    },
    besides: ["rule"],
    prose: `A user_requested decision also says what of it is still to do in the whole project: stillToDo, the indexes of those nextSteps entries, or [] when nothing is left anywhere. ${RULE_PROSE}`,
    read({ stillToDo, rule }) {
      if (!Array.isArray(stillToDo)) return {};
      if (stillToDo.length) return { state: "open", left: stillToDo };
      return { state: rule ? "standing" : "done" };
    },
  },
  /** Every place it covers, each with where it stands; being a rule is said beside it. */
  leftPlaces: {
    fields: {
      places: {
        ...PLACES,
        minItems: 0,
        description: `${ONLY} Every place in the project the decision covers, not only those this work changed: search for them. nextStep: the index of the nextSteps entry for a place still to do; without it the place is done and verified. [] only for a rule about how to work, which covers no place.`,
      },
      rule: RULE,
    },
    besides: ["rule"],
    prose: `A user_requested decision also lists places: every place in the project it covers, found by searching, each one done or with the nextStep that is left for it. ${RULE_PROSE}`,
    read({ places, rule }) {
      if (!Array.isArray(places)) return {};
      const left = places.flatMap(({ nextStep }) => (nextStep === undefined ? [] : [nextStep]));
      if (left.length) return { state: "open", left };
      return { state: rule ? "standing" : places.length ? "done" : undefined };
    },
  },
};

const RESEND = "work_update_session_work_summary { sessionId, mode: patch, decisions, nextSteps }";

/** What the receipt adds: decisions nobody spoke for, and for `readback` the words of those said to be done. */
export function receiptOf(form, decisions, changedFiles) {
  const asked = decisions.filter(({ origin }) => origin === "user_requested");
  if (form === FORMS.now || asked.length === 0) return undefined;
  const states = asked.map((decision) => ({ text: decision.text, state: form.read(decision).state }));
  const unsaid = states.filter(({ state }) => !state).map(({ text }) => text.slice(0, 80));
  const done = states.filter(({ state }) => state === "done").map(({ text }) => text.slice(0, 400));
  return {
    ...(unsaid.length ? { decisionsUnsaid: { decisions: unsaid, fix: RESEND } } : {}),
    ...(form.readsBack && done.length
      ? {
          checkDone: {
            decisions: done,
            changedFiles,
            ask: `You said these are done everywhere. Compare each one's words with changedFiles and search the project for a place that still does otherwise. If there is one: ${RESEND} with followUps.`,
          },
        }
      : {}),
  };
}
