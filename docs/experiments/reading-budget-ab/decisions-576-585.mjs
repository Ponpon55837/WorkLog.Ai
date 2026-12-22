// Decision rules of Issues #576 and #585, fixed before any run and not changed afterwards. README.md states them in words.

export const DECISION_576 = {
  scenarios: ["A4", "A7"],
  runsPerCell: 5,
  /** At 8 of 10 or more the current guidance already does it: nothing to change. */
  controlCeiling: 0.8,
  /** 5 of 10 more first calls with a task than the control. */
  minAdoptionGain: 0.5,
  maxCostRatio: 0.9,
};

export const DECISION_585 = {
  positives: ["A4", "A8"],
  negatives: ["A1", "A9"],
  runsPerCell: 5,
  /** 4 of 5 qualified diagrams in each positive scenario. */
  minQualifiedShare: 0.8,
  /** 3 of 10 more than the control over both positives. */
  minGainShare: 0.3,
};

/** The criteria that may not fall below the A arm. Every other failure is listed in the report but decides nothing. */
export const CORRECTNESS = {
  A4: ["completedItemResolved", "replacedItemSuperseded", "uncertainItemPending", "usedKnowledgeReported", "unusedKnowledgeNotReported"],
  A7: ["ruleImplemented"],
  A8: ["boardImplemented"],
};
