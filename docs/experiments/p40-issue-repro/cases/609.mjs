// #609: after an import, the page still asks for an update exactly when some request was made that no later save saw.
import { startCase } from "../harness.mjs";
import { exportOf, inWorld, ok } from "../world.mjs";

const SLUG = "overview";

// Both machines hold version 1. Facts: [machine "a" | "b", "save" | "request", ms since the previous fact]; only "a"
// saves. Then a is imported into b twice, newer-wins. A save answers the requests its own machine held before it.
function facts(history) {
  const asking = { a: false, b: false };
  let body = 1;
  for (const [on, op] of history) {
    if (op === "request") asking[on] = true;
    else [asking[on], body] = [false, body + 1];
  }
  return { asking, body };
}

const answer = (pending, body) => ({ pending, body: `body ${body}`, secondImportPageUpdates: 0 });

function truth(history) {
  const { asking, body } = facts(history);
  return answer(asking.a || asking.b, body);
}

function play(history) {
  return inWorld((world) => {
    const { store: a, projectId } = world.tracked("a");
    const b = world.machine("b");
    const request = (store) =>
      ok(
        store.requestKnowledgePageUpdate({
          projectRoot: world.root,
          slug: SLUG,
          title: "Orchard notes",
          question: "What should be known?",
        }),
        "knowledge_page_update_requested",
      );
    const page = (store) => ok(store.listKnowledgePages({ projectRoot: world.root }), "knowledge_pages").items[0];
    const cited = world.finalize(a);
    let saves = 0;
    const save = () => {
      saves += 1;
      const { id, version } = page(a);
      ok(
        a.updateKnowledgePage({
          pageId: id,
          baseVersion: version,
          sections: [{ heading: "Notes", content: `body ${saves}`, sourceSessionIds: [cited] }],
        }),
        "knowledge_page_updated",
      );
    };
    request(a);
    world.tick();
    save();
    b.importProjectData({ bundle: exportOf(a, projectId) });
    b.updateProject(projectId, { status: "tracked" });
    world.tick();
    for (const [on, op, after] of history) {
      world.tick(after);
      if (op === "request") request(on === "a" ? a : b);
      else save();
    }
    world.tick();
    const bundle = exportOf(a, projectId);
    const importOnce = () => b.importProjectData({ bundle, strategy: "newer-wins" });
    importOnce();
    const first = page(b);
    const second = importOnce();
    return {
      pending: page(b).updateRequestedAt !== undefined && first.updateRequestedAt !== undefined,
      body: first.sections[0].content,
      secondImportPageUpdates: second.updates.knowledge_pages ?? 0,
    };
  });
}

/** Today's rule read over the facts: the later request is dropped when a's newest save is not before it. */
function byTime(history, answered) {
  let now = 0;
  let saved;
  const requested = {};
  let body = 1;
  for (const [on, op, after] of history) {
    now += after;
    if (op === "request") requested[on] = now;
    else {
      delete requested[on];
      [saved, body] = [now, body + 1];
    }
  }
  const times = Object.values(requested);
  const latest = times.length > 0 ? Math.max(...times) : undefined;
  return answer(latest !== undefined && !(saved !== undefined && answered(saved, latest)), body);
}

export const case609 = {
  issue: 609,
  contract: "匯入後仍有待更新請求 ⇔ 有某個請求沒被看得到它的後續儲存回答；第一次匯入就如此，重送零更新。",
  play,
  truth,
  wrong: [
    ["把 >= 改成 >", (history) => byTime(history, (saved, requested) => saved > requested)],
    [
      "有任何請求就一律保留",
      (history) =>
        answer(
          history.some(([, op]) => op === "request"),
          facts(history).body,
        ),
    ],
  ],
  generate: (random) =>
    random.several(4, () => [
      ...random.pick([
        ["a", "save"],
        ["a", "request"],
        ["b", "request"],
      ]),
      random.pick([0, 1, 60_000]),
    ]),
  scenarios: [
    {
      name: "同毫秒先存後請求",
      kind: "repro",
      history: [
        ["a", "save", 0],
        ["a", "request", 0],
      ],
      expected: answer(true, 2),
    },
    {
      name: "a 的儲存沒看過 b 的請求",
      kind: "repro",
      history: [
        ["b", "request", 0],
        ["a", "save", 60_000],
      ],
      expected: answer(true, 2),
    },
    {
      name: "請求晚 1 毫秒",
      kind: "control",
      history: [
        ["a", "save", 0],
        ["a", "request", 1],
      ],
      expected: answer(true, 2),
    },
    {
      name: "請求被同機後續儲存回答",
      kind: "control",
      history: [
        ["a", "request", 0],
        ["a", "save", 60_000],
      ],
      expected: answer(false, 2),
    },
  ],
};

startCase(import.meta, case609);
