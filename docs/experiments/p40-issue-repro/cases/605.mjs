// #605: no candidate is stored from, and no Knowledge is written from, a Session that is void at that moment.
import { startCase } from "../harness.mjs";
import { inWorld, ok } from "../world.mjs";

// Facts: "submit", "openReview", "void", "restore", "acceptUser", "acceptAgent", all about source Session A.
function facts(history, { checkSubmit, checkUser, checkAgent }) {
  let voided = false;
  let candidate = "none";
  for (const op of history) {
    if (op === "void") voided = true;
    if (op === "restore") voided = false;
    if (op === "submit" && candidate === "none" && !(checkSubmit && voided)) candidate = "proposed";
    const check = op === "acceptUser" ? checkUser : op === "acceptAgent" ? checkAgent : undefined;
    if (check !== undefined && candidate === "proposed" && !(check && voided)) candidate = "accepted";
  }
  return { candidate, knowledgeFromSource: candidate === "accepted" ? 1 : 0 };
}

const all = { checkSubmit: true, checkUser: true, checkAgent: true };

function play(history) {
  return inWorld((world) => {
    const { store } = world.tracked();
    const source = (name) =>
      world.finalize(store, {
        workSummary: { outcomes: [], scope: [], decisions: [`Decided ${name}.`], verification: [], nextSteps: [] },
        handoffContent: `# Handoff\n## Gotcha\nFictional failure ${name} and its fix.`,
      });
    const a = source("a");
    source("b");
    world.tick();
    const { request } = ok(store.requestKnowledgeCandidates(world.root), "knowledge_candidate_request");
    const candidates = () =>
      ["proposed", "accepted", "rejected"].flatMap(
        (status) =>
          ok(store.listKnowledgeCandidates({ projectRoot: world.root, status }), "knowledge_candidates").items,
      );
    let submitted = false;
    const openReview = () => store.requestAgentReview({ projectRoot: world.root, idempotencyKey: world.key("review") });
    for (const op of history) {
      world.tick();
      if (op === "void") store.setSessionVoid({ sessionId: a, voided: true, reason: "Fictional mistake." });
      if (op === "restore") store.setSessionVoid({ sessionId: a, voided: false });
      if (op === "submit" && !submitted) {
        const result = store.submitKnowledgeCandidates({
          requestId: request.id,
          candidates: [
            { sourceSessionId: a, kind: "gotcha", title: "Frost", body: "Cover buds.", rationale: "Reusable." },
          ],
        });
        submitted = result.outcome === "knowledge_candidates_submitted";
      }
      if (op === "openReview") openReview();
      const [candidate] = candidates();
      if (op === "acceptUser" && candidate?.status === "proposed")
        store.decideKnowledgeCandidate({ candidateId: candidate.id, decision: "accept" });
      if (op === "acceptAgent" && candidate?.status === "proposed") {
        const opened = openReview();
        if (opened.outcome === "agent_review_request")
          store.submitAgentReviewVerdicts({
            requestId: opened.request.id,
            idempotencyKey: world.key("verdict"),
            verdicts: [{ itemKind: "candidate", itemId: candidate.id, verdict: "accept", reason: "Fictional." }],
          });
      }
    }
    const found = ok(store.searchKnowledge({ projectRoot: world.root, limit: 100 }), "knowledge").items;
    return { candidate: candidates()[0]?.status ?? "none", knowledgeFromSource: found.length };
  });
}

const answer = (candidate) => ({ candidate, knowledgeFromSource: candidate === "accepted" ? 1 : 0 });

export const case605 = {
  issue: 605,
  contract: "候選提交與採納寫入的當下來源已作廢時，不存成候選、不寫出知識點；還原後可再走。",
  play,
  truth: (history) => facts(history, all),
  wrong: [
    ["只在提交時查", (history) => facts(history, { ...all, checkUser: false, checkAgent: false })],
    ["只在人工採納查", (history) => facts(history, { ...all, checkSubmit: false, checkAgent: false })],
    ["作廢過就永遠擋", (history) => (history.includes("void") ? answer("none") : facts(history, all))],
  ],
  generate: (random) => [
    ...random.several(2, () => random.pick(["void", "submit"])),
    "submit",
    ...random.several(4, () => random.pick(["void", "restore", "openReview", "acceptUser", "acceptAgent"])),
  ],
  scenarios: [
    { name: "提交前作廢", kind: "repro", history: ["void", "submit"], expected: answer("none") },
    {
      name: "提交後作廢，人工採納",
      kind: "repro",
      history: ["submit", "void", "acceptUser"],
      expected: answer("proposed"),
    },
    {
      name: "開啟 Agent 審查後作廢",
      kind: "repro",
      history: ["submit", "openReview", "void", "acceptAgent"],
      expected: answer("proposed"),
    },
    { name: "來源有效，人工採納", kind: "control", history: ["submit", "acceptUser"], expected: answer("accepted") },
    { name: "來源有效，Agent 採納", kind: "control", history: ["submit", "acceptAgent"], expected: answer("accepted") },
    {
      name: "作廢後還原再提交採納",
      kind: "control",
      history: ["void", "restore", "submit", "acceptUser"],
      expected: answer("accepted"),
    },
  ],
};

startCase(import.meta, case605);
