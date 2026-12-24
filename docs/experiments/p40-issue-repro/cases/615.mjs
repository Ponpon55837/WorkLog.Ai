// #615: a voided record is never answered as the attachment of different content, and never comes back by a resend.
import { startCase } from "../harness.mjs";
import { inWorld, ok } from "../world.mjs";

const REFERENCE = "https://example.invalid/ci/run/42";

// Facts, one reference throughout: ["attach", summary], ["void"], ["unvoid"]. What the product should answer to the
// corrected summary (a new record, or a clear refusal) is not decided; these three properties are.
const truth = () => ({ answeredWithVoidedOther: false, voidedCameBack: false, voidedRecordKept: true });

/** The one record the reference holds today, read over the facts. */
function facts(history) {
  let record;
  let everVoided = false;
  let answeredWithVoidedOther = false;
  for (const [op, summary] of history) {
    if (op === "attach" && !record) record = { summary, voided: false };
    else if (op === "attach" && record.voided && record.summary !== summary) answeredWithVoidedOther = true;
    if (op === "void" && record) [record.voided, everVoided] = [true, true];
    if (op === "unvoid" && record) record.voided = false;
  }
  return { record, everVoided, answeredWithVoidedOther };
}

function play(history) {
  return inWorld((world) => {
    const { store } = world.tracked();
    const sessionId = world.finalize(store);
    const records = () => store.getSessionDetail(sessionId).evidence;
    const voided = new Set();
    let answeredWithVoidedOther = false;
    for (const [op, summary] of history) {
      world.tick();
      if (op === "attach") {
        const result = store.attachEvidence({ sessionId, kind: "test", reference: REFERENCE, summary });
        if (result.outcome === "evidence_attached" && result.evidence.voided && result.evidence.summary !== summary)
          answeredWithVoidedOther = true;
        continue;
      }
      const target = records().find((record) => (op === "void" ? !record.voided : record.voided));
      if (!target) continue;
      ok(
        store.setEvidenceVoid({ evidenceId: target.id, voided: op === "void", reason: "Fictional mistake." }),
        "evidence_void_updated",
      );
      if (op === "void") voided.add(target.summary);
      else voided.delete(target.summary);
    }
    return {
      answeredWithVoidedOther,
      voidedCameBack: records().some((record) => !record.voided && voided.has(record.summary)),
      voidedRecordKept: [...voided].every((summary) =>
        records().some((record) => record.voided && record.summary === summary),
      ),
    };
  });
}

const clean = truth();
const corrected = [["attach", "CI passed"], ["void"], ["attach", "CI failed"]];

export const case615 = {
  issue: 615,
  contract: "同參照的更正摘要不得回成「已附加（作廢的舊紀錄）」；作廢內容不因重送復活。",
  play,
  truth,
  wrong: [
    [
      "改回 duplicate: false 但仍回作廢列",
      (history) => ({ ...truth(), answeredWithVoidedOther: facts(history).answeredWithVoidedOther }),
    ],
    [
      "把作廢列改寫成更正後的摘要",
      (history) => ({ ...truth(), voidedRecordKept: !facts(history).answeredWithVoidedOther }),
    ],
    [
      "任何重送都讓作廢列重新生效",
      (history) => {
        const { everVoided } = facts(history);
        return { ...truth(), voidedCameBack: everVoided && history.at(-1)[0] === "attach" };
      },
    ],
  ],
  generate: (random) =>
    random.several(6, () => random.pick([["attach", "CI passed"], ["attach", "CI failed"], ["void"], ["unvoid"]])),
  scenarios: [
    { name: "作廢後以同參照送更正摘要", kind: "repro", history: corrected, expected: clean },
    {
      name: "作廢後原樣重送不復活",
      kind: "control",
      history: [["attach", "CI passed"], ["void"], ["attach", "CI passed"]],
      expected: clean,
    },
    {
      name: "沒作廢時原樣重送",
      kind: "control",
      history: [
        ["attach", "CI passed"],
        ["attach", "CI passed"],
      ],
      expected: clean,
    },
  ],
};

startCase(import.meta, case615);
