// #608: overturning an Agent archive restores only while that archive is still what made the Knowledge archived.
import { startCase } from "../harness.mjs";
import { inWorld, ok } from "../world.mjs";

// Facts after the Agent archived it: [op, ms since the previous fact], op "restore" | "archive" (by the person).
// One that would change nothing is not a fact. The history ends with the person overturning the Agent's verdict.
function facts(history) {
  let status = "archived";
  let owner = "agent";
  const changes = [];
  for (const [op, after] of history) {
    const next = op === "restore" ? "active" : "archived";
    if (next === status) continue;
    [status, owner] = [next, "person"];
    changes.push(after);
  }
  return { status, owner, changes };
}

const restored = { action: "restored", status: "active" };
const unchanged = (status) => ({ action: "unchanged", status });

function truth(history) {
  const { status, owner } = facts(history);
  return owner === "agent" ? restored : unchanged(status);
}

function play(history) {
  return inWorld((world) => {
    const { store } = world.tracked();
    const sessionId = world.finalize(store, { changedFiles: ["src/seed.ts"] });
    world.tick();
    const { knowledge } = ok(
      store.recordKnowledge({
        projectRoot: world.root,
        idempotencyKey: "knowledge",
        sessionId,
        kind: "gotcha",
        title: "Fictional frost",
        body: "Cover buds.",
        appliesTo: ["src/**"],
      }),
      "knowledge_recorded",
    );
    world.finalize(store, { changedFiles: ["src/file.ts"] });
    world.tick();
    const { request } = ok(
      store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }),
      "agent_review_request",
    );
    world.tick();
    ok(
      store.submitAgentReviewVerdicts({
        requestId: request.id,
        idempotencyKey: "verdict",
        verdicts: [{ itemKind: "knowledge", itemId: knowledge.id, verdict: "archive", reason: "Fictional." }],
      }),
      "agent_review_verdicts_submitted",
    );
    for (const [op, after] of history) {
      world.tick(after);
      ok(
        store.updateKnowledge({
          projectRoot: world.root,
          knowledgeId: knowledge.id,
          status: op === "restore" ? "active" : "archived",
        }),
        "knowledge_updated",
      );
    }
    world.tick();
    const listed = () =>
      ok(store.listAgentReviewedKnowledge({ projectRoot: world.root }), "agent_reviewed_knowledge").items[0];
    const seen = listed();
    const result = ok(
      store.overturnAgentReview({
        projectRoot: world.root,
        itemKind: "knowledge",
        itemId: knowledge.id,
        expectedRequestId: seen.requestId,
        expectedKnowledgeRevision: seen.knowledgeRevision,
      }),
      "agent_review_overturned",
    );
    return { action: result.reviewedKnowledge.action, status: result.reviewedKnowledge.knowledge.status };
  });
}

export const case608 = {
  issue: 608,
  contract: "推翻 Agent 封存只在知識點仍因那次封存而封存時還原；之後有人改過狀態就回 unchanged、不動它。",
  play,
  truth,
  wrong: [
    [
      "只看目前是否封存（今天的規則）",
      (history) => (facts(history).status === "archived" ? restored : unchanged("active")),
    ],
    [
      "比時間：之後有嚴格較晚的狀態變更才不還原",
      (history) => {
        const { status, changes } = facts(history);
        return status === "archived" && changes.every((after) => after === 0) ? restored : unchanged(status);
      },
    ],
    ["一律不還原", (history) => unchanged(facts(history).status)],
  ],
  generate: (random) => random.several(4, () => [random.pick(["restore", "archive"]), random.pick([0, 1, 60_000])]),
  scenarios: [
    {
      name: "還原後重新封存",
      kind: "repro",
      history: [
        ["restore", 60_000],
        ["archive", 60_000],
      ],
      expected: unchanged("archived"),
    },
    {
      name: "同一毫秒還原又封存",
      kind: "repro",
      history: [
        ["restore", 0],
        ["archive", 0],
      ],
      expected: unchanged("archived"),
    },
    { name: "封存後直接推翻", kind: "control", history: [], expected: restored },
    { name: "使用者已還原", kind: "control", history: [["restore", 60_000]], expected: unchanged("active") },
  ],
};

startCase(import.meta, case608);
