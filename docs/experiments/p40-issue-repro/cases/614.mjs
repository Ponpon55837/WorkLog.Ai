// #614: a newer-wins import changes a link only when the imported copy was made on top of the one held here.
import { startCase } from "../harness.mjs";
import { exportOf, inWorld, ok } from "../world.mjs";

// Both machines hold C -> A "related". Facts: [machine, relation, ms since the previous fact]: that machine sets the
// relation (nothing when it already is that). Then a is imported into b, newer-wins: preview, apply, apply again.
function facts(history) {
  const head = { a: { relation: "related", edits: [] }, b: { relation: "related", edits: [] } };
  let edit = 0;
  let now = 0;
  for (const [on, relation, after] of history) {
    now += after;
    if (head[on].relation === relation) continue;
    edit += 1;
    head[on] = { relation, edits: [...head[on].edits, edit], at: now };
  }
  return head;
}

const answer = (relation, conflicts) => ({ relation, previewConflicts: conflicts, conflicts, secondImportWrites: 0 });

/** O(n^2): a descends from b when every edit of b is among the edits of a. */
const descends = (a, b) => b.edits.every((edit) => a.edits.includes(edit));

function truth(history) {
  const { a, b } = facts(history);
  if (a.relation === b.relation) return answer(b.relation, 0);
  if (descends(a, b)) return answer(a.relation, 0);
  return answer(b.relation, descends(b, a) ? 0 : 1);
}

function play(history) {
  return inWorld((world) => {
    const { store: a, projectId } = world.tracked("a");
    const earlier = world.finalize(a);
    const later = world.finalize(a);
    const set = (store, relation) =>
      ok(
        store.linkSessions({ sessionId: later, relatedSessionId: earlier, relation, linked: true }, "web"),
        "session_link_updated",
      );
    world.tick();
    set(a, "related");
    const b = world.machine("b");
    b.importProjectData({ bundle: exportOf(a, projectId) });
    b.updateProject(projectId, { status: "tracked" });
    world.tick();
    for (const [on, relation, after] of history) {
      world.tick(after);
      set(on === "a" ? a : b, relation);
    }
    world.tick();
    const input = { bundle: exportOf(a, projectId), strategy: "newer-wins" };
    const preview = b.previewProjectDataImport(input);
    const first = b.importProjectData(input);
    const second = b.importProjectData(input);
    const rows = exportOf(b, projectId).tables.session_links.filter((row) => !row.removed_at);
    return {
      relation: rows.map((row) => row.relation).join(),
      previewConflicts: preview.conflicts.session_links ?? 0,
      conflicts: first.conflicts.session_links ?? 0,
      secondImportWrites: (second.additions.session_links ?? 0) + (second.updates.session_links ?? 0),
    };
  });
}

/** The later of the two edits wins, silently. */
function laterWins(history) {
  const { a, b } = facts(history);
  return answer((a.at ?? 0) > (b.at ?? 0) ? a.relation : b.relation, 0);
}

export const case614 = {
  issue: 614,
  contract: "匯入版建立在本機版之上才套用；本機較新就保留；兩邊各改且內容不同要列衝突並保留本機。",
  play,
  truth,
  wrong: [
    ["較晚的時間贏（今天的規則）", laterWins],
    [
      "只要兩邊不同就列衝突",
      (history) => {
        const { a, b } = facts(history);
        return answer(b.relation, a.relation === b.relation ? 0 : 1);
      },
    ],
  ],
  generate: (random) =>
    random.several(5, () => [random.pick(["a", "b"]), random.pick(["related", "continues"]), random.pick([1, 60_000])]),
  scenarios: [
    { name: "原回報：來源單邊更正", kind: "gone", history: [["a", "continues", 1]], expected: answer("continues", 0) },
    {
      name: "兩邊各改，匯入版較晚",
      kind: "repro",
      history: [
        ["b", "continues", 1],
        ["b", "related", 1],
        ["a", "continues", 60_000],
      ],
      expected: answer("related", 1),
    },
    {
      name: "兩邊各改，匯入版較早",
      kind: "repro",
      history: [
        ["a", "continues", 1],
        ["b", "continues", 1],
        ["b", "related", 60_000],
      ],
      expected: answer("related", 1),
    },
    { name: "原樣重送", kind: "control", history: [], expected: answer("related", 0) },
    {
      name: "舊檔不覆蓋本機較新更正",
      kind: "control",
      history: [["b", "continues", 60_000]],
      expected: answer("continues", 0),
    },
    {
      name: "兩邊改成同一內容",
      kind: "control",
      history: [
        ["a", "continues", 1],
        ["b", "continues", 60_000],
      ],
      expected: answer("continues", 0),
    },
  ],
};

startCase(import.meta, case614);
