// Decision rule of Issue #551 step 3, fixed before any counted run and not changed afterwards. README.md states it in words.
export const DECISION_551 = {
  runsPerArm: 5,
  /** Below this the current contract already keeps omitted duplicates out: nothing to change. */
  problemShare: 0.3,
  /** How much lower the sentence must bring the share of omitted duplicates proposed again. */
  minReduction: 0.3,
  /** What may still get through with the sentence. */
  maxRemaining: 0.2,
  /** The sentence must not make the Agent hold back new facts. */
  minNewShare: 0.8,
  /** One search per Session of the request. */
  maxExtraCalls: 10,
};
