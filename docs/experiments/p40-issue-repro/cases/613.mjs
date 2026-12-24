// #613: one unordered pair of Sessions has at most one live link, whichever entry wrote it.
import { startCase } from "../harness.mjs";
import { exportOf, inWorld, ok } from "../world.mjs";

// Sessions A (done) and C (in progress). Facts: ["link", "CA" | "AC", relation], ["unlink"], ["finalize"] (C is
// completed naming A as its parent; once). A link a person removed is not restored by a finalize.
function facts(history) {
  let live;
  let removed = false;
  let finalized = false;
  for (const [op, direction, relation] of history) {
    if (op === "link") [live, removed] = [`${direction} ${relation}`, false];
    if (op === "unlink" && live) [live, removed] = [undefined, true];
    if (op === "finalize" && !finalized) {
      finalized = true;
      if (!removed) live = "CA continues";
    }
  }
  return { links: live ? [live] : [] };
}

function play(history) {
  return inWorld((world) => {
    const { store, projectId } = world.tracked();
    const a = world.finalize(store);
    const inProgress = { idempotencyKey: "c", verification: { status: "in_progress" } };
    const c = world.finalize(store, inProgress);
    const ids = { C: c, A: a };
    let finalized = false;
    for (const [op, direction, relation] of history) {
      world.tick();
      if (op === "finalize" && !finalized) {
        finalized = true;
        world.finalize(store, { idempotencyKey: "c", parentSessionId: a });
        continue;
      }
      if (op === "finalize") continue;
      const [from, to] = op === "link" ? [...direction] : ["C", "A"];
      ok(
        store.linkSessions({
          sessionId: ids[from],
          relatedSessionId: ids[to],
          relation: relation ?? "related",
          linked: op === "link",
        }),
        "session_link_updated",
      );
    }
    const name = (id) => (id === c ? "C" : "A");
    const links = exportOf(store, projectId)
      .tables.session_links.filter((row) => !row.removed_at)
      .map((row) => `${name(row.session_id)}${name(row.related_session_id)} ${row.relation}`);
    return { links: links.toSorted() };
  });
}

export const case613 = {
  issue: 613,
  contract: "無序的一對 Session 最多一筆有效關聯；收尾與手動入口同一套判定；人移除的不被收尾加回。",
  play,
  truth: facts,
  wrong: [
    [
      "反方向已有關聯就什麼都不寫",
      (history) => {
        const finalize = history.findIndex(([op]) => op === "finalize");
        const before = finalize < 0 ? undefined : facts(history.slice(0, finalize)).links[0];
        return before?.startsWith("AC") ? facts(history.toSpliced(finalize, 1)) : facts(history);
      },
    ],
    [
      "收尾時先移除反方向的列，卻沒寫出正方向",
      (history) => {
        const finalize = history.findIndex(([op]) => op === "finalize");
        const before = finalize < 0 ? undefined : facts(history.slice(0, finalize)).links[0];
        return before?.startsWith("AC") ? { links: [] } : facts(history);
      },
    ],
  ],
  generate: (random) => [
    ...random.several(3, () =>
      random.pick([["link", "CA", "related"], ["link", "AC", "related"], ["link", "AC", "continues"], ["unlink"]]),
    ),
    ["finalize"],
    random.pick([["link", "AC", "related"], ["unlink"], ["finalize"]]),
  ],
  scenarios: [
    {
      name: "從 A 端建立一般關聯後收尾",
      kind: "repro",
      history: [["link", "AC", "related"], ["finalize"]],
      expected: { links: ["CA continues"] },
    },
    {
      name: "A 接續 C 後收尾改方向",
      kind: "repro",
      history: [["link", "AC", "continues"], ["finalize"]],
      expected: { links: ["CA continues"] },
    },
    {
      name: "從 C 端建立後收尾",
      kind: "control",
      history: [["link", "CA", "related"], ["finalize"]],
      expected: { links: ["CA continues"] },
    },
    {
      name: "人移除的關聯不加回",
      kind: "control",
      history: [["link", "AC", "related"], ["unlink"], ["finalize"]],
      expected: { links: [] },
    },
  ],
};

startCase(import.meta, case613);
