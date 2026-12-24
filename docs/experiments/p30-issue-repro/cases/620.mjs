// #620: a Session behind the page's position that becomes related is listed until a token that showed it confirms it.
import assert from "node:assert/strict";
import { compareRandomly, startCase, tick, World } from "../harness.mjs";
import { relatedToPage } from "../truth.mjs";

const SLUG = "architecture";
const ROUTES = "src/harbor/routes.ts";
const day = (date) => `2026-11-${date}T08:00:00.000Z`;

/**
 * A page whose section Routing cites `source` (10 November), reviewed through `reviewed` (12 November). After it: `old`
 * (9 November, no files) and `newer` (14 November, same file). `steps` then act.
 */
function setup() {
  const world = new World();
  world.project("alpha");
  const projectRoot = world.root("alpha");
  world.session("alpha", "source", { files: [ROUTES], completedAt: day("10") });
  world.session("alpha", "reviewed", { files: [ROUTES], completedAt: day("12") });
  world.store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const context = () => {
    tick();
    const result = world.store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    assert.equal(result.outcome, "knowledge_page_context");
    return result;
  };
  tick();
  const saved = world.store.saveKnowledgePage({
    projectRoot,
    slug: SLUG,
    idempotencyKey: world.key(),
    reviewToken: context().reviewToken,
    sections: [{ heading: "Routing", content: "Synthetic.", sourceSessionIds: [world.idOf("source")] }],
  });
  assert.equal(saved.outcome, "knowledge_page_saved");
  const pageId = saved.page.id;

  /** A token together with what was true of each Session when it was read. */
  const readToken = () => {
    const result = context();
    const facts = world.facts();
    const related = new Set(
      facts.sessions.map((s) => s.id).filter((id) => relatedToPage(facts, pageId, id)),
    );
    return { result, related };
  };
  const acknowledged = new Set();
  const confirm = ({ result, related }) => {
    tick();
    const through = result.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
    const marked = world.store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken: result.reviewToken,
      ...(through ? { throughSessionId: through } : {}),
    });
    // A token with nothing left to confirm is refused; nothing is acknowledged then.
    if (marked.outcome === "knowledge_page_checked") for (const id of related) acknowledged.add(id);
  };
  confirm(readToken());
  world.session("alpha", "old", { completedAt: day("09") });
  world.session("alpha", "newer", { files: [ROUTES], completedAt: day("14") });

  let held;
  const link = (from, to) => {
    tick();
    const result = world.store.linkSessions({
      sessionId: world.idOf(from),
      relatedSessionId: world.idOf(to),
      relation: "related",
      linked: true,
    });
    assert.equal(result.outcome, "session_link_updated");
  };
  const steps = {
    confirm: () => confirm(readToken()),
    hold: () => (held = readToken()),
    confirmHeld: () => held && confirm(held),
    file: () => {
      tick();
      world.store.updateSessionMetadata({ sessionId: world.idOf("old"), changedFiles: [ROUTES], changedFilesMode: "replace" });
    },
    otherFile: () => {
      tick();
      world.store.updateSessionMetadata({ sessionId: world.idOf("old"), changedFiles: ["docs/other.md"], changedFilesMode: "replace" });
    },
    linkOut: () => link("old", "source"),
    linkIn: () => link("source", "old"),
    linkElsewhere: () => link("old", "reviewed"),
    title: () => {
      tick();
      world.store.updateSessionTitle({ sessionId: world.idOf("old"), title: "Renamed" });
    },
  };
  return { world, pageId, steps, context, acknowledged };
}

/** Is `old` waiting in the next read, and how often. */
function ask(steps) {
  const env = setup();
  try {
    for (const step of steps) env.steps[step]();
    const old = env.world.idOf("old");
    const listed = env
      .context()
      .sessions.filter(({ id, reasons }) => id === old && reasons?.some((r) => r === "late" || r === "new"));
    const waits = relatedToPage(env.world.facts(), env.pageId, old) && !env.acknowledged.has(old);
    return { answer: { old: listed.length }, truth: { old: waits ? 1 : 0 }, ask: { steps } };
  } finally {
    env.world.close();
  }
}

const scenario = (kind, name, steps, old) => ({ kind, name, expected: { old }, run: () => ask(steps) });

export const case620 = {
  issue: 620,
  contract:
    "位置前的 Session 後來與某段相關（新增共同檔案，或與該段來源建立關聯）⟹ 下次讀取列出它一次，直到讀到它的憑證確認；無關的改動不列。",
  wrong: [
    ["用第一次寫入的修訂判斷（議題描述的舊行為）", () => ({ old: 0 })],
    ["只看檔案不看關聯", ({ truth, ask }) => (ask.steps.some((s) => s.startsWith("link")) ? { old: 0 } : truth)],
    ["舊憑證也算看過", ({ truth, ask }) => (ask.steps.includes("confirmHeld") ? { old: 0 } : truth)],
    ["任何改動都重新列出", () => ({ old: 1 })],
    ["確認後仍一直列出", ({ truth, ask }) => (ask.steps.includes("file") || truth.old ? { old: 1 } : truth)],
  ],
  scenarios: [
    scenario("repro", "表列 1：先確認新工作，再補檔案", ["confirm", "file"], 1),
    scenario("repro", "表列 2：讀憑證、補檔案、用原憑證確認", ["hold", "file", "confirmHeld"], 1),
    scenario("repro", "表列 3：先確認新工作，再建立關聯", ["confirm", "linkOut"], 1),
    scenario("control", "表列 4：先補檔案再確認", ["file", "confirm"], 0),
    scenario("control", "表列 4：先建立關聯再確認", ["linkOut", "confirm"], 0),
    scenario("control", "表列 4 前半：補檔案後列得出", ["file"], 1),
    scenario("repro", "只改關聯（來源指向舊紀錄）", ["confirm", "linkIn"], 1),
    scenario("repro", "只改關聯：讀憑證、建關聯、用原憑證確認", ["hold", "linkOut", "confirmHeld"], 1),
    scenario("control", "補上無關檔案", ["confirm", "otherFile"], 0),
    scenario("control", "關聯到沒被引用的紀錄", ["confirm", "linkElsewhere"], 0),
    scenario("control", "只改標題", ["confirm", "title"], 0),
    scenario("control", "看過後重送同一關聯", ["linkOut", "confirm", "linkOut"], 0),
  ],
  random: () =>
    compareRandomly({
      seeds: 12,
      generate: (next) => {
        const all = [
          "confirm",
          "hold",
          "confirmHeld",
          "file",
          "otherFile",
          "linkOut",
          "linkIn",
          "linkElsewhere",
          "title",
        ];
        // One way of becoming related at most: a link or files removed again is a rule this case does not judge.
        const steps = Array.from({ length: 1 + next(5) }, () => all[next(all.length)]);
        return steps.includes("file") ? steps.filter((step) => step !== "otherFile") : steps;
      },
      compare: (steps) => {
        const { answer, truth } = ask(steps);
        return { answer, right: truth };
      },
    }),
};

startCase(import.meta, case620);
