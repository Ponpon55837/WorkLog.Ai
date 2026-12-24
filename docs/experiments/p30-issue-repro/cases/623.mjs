// #623: one Session holds at most one effective report on one Knowledge.
import { compareRandomly, startCase, tick, World } from "../harness.mjs";

const LIST = { applied: "appliedKnowledgeIds", contradicted: "contradictedKnowledgeIds" };

/**
 * `steps` are [session, kind] reports sent after the Session was saved. Which of two opposite reports of one Session
 * takes effect is not decided, so both rules pass: an accepted report (no warning) replaces the earlier one; a report
 * answered with a warning leaves it. The truth: keep one report per Session by that rule, then the Knowledge is in
 * review when its last contradiction is later than its last confirmation, by the Session's completion time.
 */
function ask(steps, { together = false } = {}) {
  const world = new World();
  try {
    world.project("alpha");
    world.knowledge("alpha", "K");
    // Both Sessions complete at one instant when `together`: the time alone then orders nothing.
    const at = new Date(Date.now() + 1).toISOString();
    tick();
    const made = new Set();
    const stance = new Map();
    for (const [session, kind] of steps) {
      if (!made.has(session)) {
        world.session("alpha", session, together ? { completedAt: at } : {});
        made.add(session);
      }
      tick();
      const result = world.store.updateSessionMetadata({
        sessionId: world.idOf(session),
        [LIST[kind]]: [world.idOf("K")],
      });
      const warned = (result.knowledgeWarnings ?? []).length > 0;
      if (!warned) stance.set(session, kind);
    }
    const item = world.store.searchKnowledge({ projectRoot: world.root("alpha") }).items[0];
    const answer = {
      confirmed: item.evidence?.confirmed ?? 0,
      contradicted: item.evidence?.contradicted ?? 0,
      review: item.review !== undefined,
    };
    const facts = world.facts();
    const completed = new Map(facts.sessions.map((s) => [world.nameOf(s.id), s.completed_at]));
    const latest = (kind) =>
      [...stance]
        .filter(([, held]) => held === kind)
        .map(([session]) => completed.get(session))
        .sort()
        .at(-1) ?? "";
    const truth = {
      confirmed: [...stance.values()].filter((kind) => kind === "applied").length,
      contradicted: [...stance.values()].filter((kind) => kind === "contradicted").length,
      review: latest("contradicted") > latest("applied"),
    };
    return { answer, truth, ask: { steps } };
  } finally {
    world.close();
  }
}

const view = (confirmed, contradicted, review) => ({ confirmed, contradicted, review });
const scenario = (kind, name, steps, expected, options) => ({ kind, name, expected, run: () => ask(steps, options) });

// The hand answers below follow the rule the product's receipt claims today (accepted, no warning): the later report
// replaces the earlier. A fix that warns instead changes the truth, and `expected` then has to follow it.
export const case623 = {
  issue: 623,
  contract:
    "同一 Session 對同一 Knowledge 最多一個有效表態，確認與反駁數、複查判斷、回條三者依同一個有效表態（取代或拒絕未定，回條沒有警告即視為取代）。",
  wrong: [
    ["兩邊都留（今天的行為）", ({ answer }) => answer],
    ["只改計數，不改複查", ({ answer, truth }) => ({ ...truth, review: answer.review })],
    ["只改複查，不改計數", ({ answer, truth }) => ({ ...answer, review: truth.review })],
    ["反駁永遠贏", ({ truth }) => (truth.confirmed + truth.contradicted === 1 ? view(0, 1, true) : truth)],
    ["同時間讓反駁贏", ({ truth }) => (truth.confirmed + truth.contradicted === 2 ? { ...truth, review: true } : truth)],
  ],
  scenarios: [
    scenario(
      "repro",
      "同一筆先套用再反駁",
      [
        ["B", "applied"],
        ["B", "contradicted"],
      ],
      view(0, 1, true),
    ),
    scenario(
      "repro",
      "同一筆先反駁再套用",
      [
        ["B", "contradicted"],
        ["B", "applied"],
      ],
      view(1, 0, false),
    ),
    scenario(
      "control",
      "兩筆不同 Session 先確認後反駁",
      [
        ["B", "applied"],
        ["C", "contradicted"],
      ],
      view(1, 1, true),
    ),
    scenario(
      "control",
      "兩筆不同 Session 同一完成時間",
      [
        ["B", "applied"],
        ["C", "contradicted"],
      ],
      view(1, 1, false),
      { together: true },
    ),
    scenario(
      "control",
      "同一補報重送",
      [
        ["B", "contradicted"],
        ["B", "contradicted"],
      ],
      view(0, 1, true),
    ),
  ],
  random: () =>
    compareRandomly({
      seeds: 12,
      generate: (next) =>
        Array.from({ length: 1 + next(5) }, () => [["B", "C"][next(2)], ["applied", "contradicted"][next(2)]]),
      compare: (steps) => {
        const { answer, truth } = ask(steps);
        return { answer, right: truth };
      },
    }),
};

startCase(import.meta, case623);
