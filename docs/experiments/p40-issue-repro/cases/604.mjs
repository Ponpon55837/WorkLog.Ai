// #604: after an explicit origin correction, a decision nobody judged carries the review state a new one would.
import { startCase } from "../harness.mjs";
import { inWorld, ok } from "../world.mjs";

const TEXT = "Prune the fictional trees in winter.";
const AUTO = "agent_autonomous";
const USER = "user_requested";

// Facts: ["create", origin | "string"], then ["origin", origin | "string"] or ["review", verdict].
// A "string" write names no origin and keeps the recorded one; a review is of an autonomous decision only.
function facts(history) {
  let origin = "unspecified";
  let verdict;
  let previousDefault;
  for (const [op, value] of history.length > 0 ? history : [["create", "string"]]) {
    if (op === "review") {
      if (origin === AUTO) verdict = value;
      continue;
    }
    previousDefault ??= value === AUTO ? "pending" : "confirmed";
    if (value !== "string") origin = value;
  }
  return { origin, verdict, previousDefault: previousDefault ?? "confirmed" };
}

const shape = (status) => ({ reviewStatus: status, inPendingList: status === "pending" });

function truth(history) {
  const { origin, verdict } = facts(history);
  return shape(verdict ?? (origin === AUTO ? "pending" : "confirmed"));
}

function play(history) {
  return inWorld((world) => {
    const { store } = world.tracked();
    const entry = (value) => (value === "string" ? TEXT : { text: TEXT, origin: value });
    const steps = history.length > 0 && history[0][0] === "create" ? history : [["create", "string"], ...history];
    const summary = (value) => ({
      outcomes: [],
      scope: [],
      decisions: [entry(value)],
      verification: [],
      nextSteps: [],
    });
    const sessionId = world.finalize(store, { workSummary: summary(steps[0][1]) });
    const listed = (status) =>
      ok(store.listSessionDecisions({ projectRoot: world.root, status }), "session_decisions").items;
    let origin = steps[0][1];
    for (const [op, value] of steps.slice(1)) {
      world.tick();
      if (op === "review") {
        if (origin !== AUTO) continue;
        const [decision] = listed("all");
        ok(
          store.reviewSessionDecision({ decisionId: decision.id, projectRoot: world.root, reviewStatus: value }),
          "session_decision_reviewed",
        );
        continue;
      }
      if (value !== "string") origin = value;
      ok(
        store.updateSessionWorkSummary({
          sessionId,
          idempotencyKey: world.key("summary"),
          mode: "patch",
          workSummary: { decisions: [entry(value)] },
        }),
        "work_summary_updated",
      );
    }
    const [decision] = listed("all");
    return { reviewStatus: decision.reviewStatus, inPendingList: listed("pending").length === 1 };
  });
}

export const case604 = {
  issue: 604,
  contract: "沒有裁決的決策在明確更正來源後，審查狀態等於以新來源新建；有裁決的保留裁決。",
  play,
  truth,
  wrong: [
    [
      "只在改成自主決策時重設",
      (history) => {
        const { origin, verdict, previousDefault } = facts(history);
        return shape(
          verdict ?? (origin === AUTO ? "pending" : history.some(([, v]) => v === AUTO) ? "pending" : previousDefault),
        );
      },
    ],
    [
      "任何來源更正都依新來源重設，連裁決一起蓋掉",
      (history) => shape(facts(history).origin === AUTO ? "pending" : "confirmed"),
    ],
  ],
  generate: (random) => [
    ["create", random.pick(["string", AUTO, USER])],
    ...random.several(4, () =>
      random.pick([
        ["origin", AUTO],
        ["origin", USER],
        ["origin", "string"],
        ["review", "confirmed"],
        ["review", "rejected"],
      ]),
    ),
  ],
  scenarios: [
    {
      name: "字串決策更正為自主決策",
      kind: "repro",
      history: [
        ["create", "string"],
        ["origin", AUTO],
      ],
      expected: shape("pending"),
    },
    {
      name: "未審的自主決策更正為使用者要求",
      kind: "repro",
      history: [
        ["create", AUTO],
        ["origin", USER],
      ],
      expected: shape("confirmed"),
    },
    { name: "新建自主決策", kind: "control", history: [["create", AUTO]], expected: shape("pending") },
    {
      name: "省略來源的重寫",
      kind: "control",
      history: [
        ["create", AUTO],
        ["origin", "string"],
      ],
      expected: shape("pending"),
    },
    {
      name: "已駁回的裁決在來源改走又改回後保留",
      kind: "control",
      history: [
        ["create", AUTO],
        ["review", "rejected"],
        ["origin", USER],
        ["origin", AUTO],
      ],
      expected: shape("rejected"),
    },
  ],
};

startCase(import.meta, case604);
