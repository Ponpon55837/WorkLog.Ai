// 隨機歷史沒有碰到的錯版，寫成直接的情境：對的式子要好，改壞的要壞。node run-scenes.mjs（外面包 timeout 120）
import { whole } from "./lab.mjs";
import { expect, finalize, knowledge, report, seed } from "./operations.mjs";
import { clock, World } from "./world.mjs";
const get = (m, sql, ...v) => m.store.db.prepare(sql).get(...v);
const send = (w, from, to, more) => w.import(to, w.export(from), more);
const noteId = (m, key) => get(m, "SELECT id FROM knowledge WHERE idempotency_key = ?", key).id;
const title = (w, m, key, text) =>
  w.edit(m, (s) =>
    s.updateSessionTitle({
      sessionId: get(m, "SELECT id FROM sessions WHERE idempotency_key = ?", key).id,
      title: text,
    }),
  );
const titleOf = (m, key) => get(m, "SELECT title FROM sessions WHERE idempotency_key = ?", key).title;
const archive = (w, m, id) =>
  w.edit(m, (s) =>
    expect(s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, status: "archived" }), "knowledge_updated"),
  );
const SCENES = [
  [
    "wrong",
    "restore keeps the author",
    "還原後改兩次",
    (w, a, b) => {
      w.backup(a);
      title(w, a, "P-session-1", "Lost edit");
      send(w, a, b);
      w.restore(a, a.backups[0]);
      title(w, a, "P-session-1", "First");
      title(w, a, "P-session-1", "Second");
      const list = send(w, a, b);
      return [list.size === 0, `B 的標題 ${titleOf(b, "P-session-1")}，列出 ${list.size}`];
    },
  ],
  [
    "wrong",
    "take back keeps the author",
    "取回後改兩次",
    (w, a, b) => {
      const file = w.export(a);
      title(w, a, "Q-session-1", "Lost edit");
      send(w, a, b);
      const { id, name } = w.project(a, "Q");
      w.edit(a, (s) => s.deleteProject(id, name), { deletes: `project ${id}` });
      w.takeBack(a, file, id);
      a.store.updateProject(id, { status: "tracked" });
      title(w, a, "Q-session-1", "First");
      title(w, a, "Q-session-1", "Second");
      const list = send(w, a, b);
      return [list.size === 0, `B 的標題 ${titleOf(b, "Q-session-1")}，列出 ${list.size}`];
    },
  ],
  [
    "wrong",
    "held one step",
    "三層取代，中間那層被人封存",
    (w, a, b) => {
      const old = noteId(a, "P-note-1");
      const middle = w.edit(a, (s) => knowledge(s, w.roots.P, "middle", { supersedesId: old })).id;
      w.edit(a, (s) => knowledge(s, w.roots.P, "top", { supersedesId: middle }));
      w.edit(b, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: old, body: "Changed on B" }));
      send(w, a, b);
      return [
        get(b, "SELECT status FROM knowledge WHERE id = ?", old).status !== "archived",
        `B 顯示最舊的一筆：${get(b, "SELECT status FROM knowledge WHERE id = ?", old).status}`,
      ];
    },
  ],
  [
    "wrong",
    "confirm: time compares",
    "反駁的那台時鐘快一天，人看過後確認",
    (w, a, b) => {
      const id = noteId(a, "P-note-1");
      b.skew = 86_400_000;
      w.edit(b, (s) => finalize(s, w.roots.P, "against", { contradictedKnowledgeIds: [id] }));
      send(w, b, a);
      w.edit(a, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, confirm: true }));
      const review = get(a, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r;
      return [review !== null, `確認之後：${review ? "還在待複查" : "離開待複查"}`];
    },
  ],
  [
    "wrong",
    "the cursor returns anywhere",
    "檢查游標的 Session 回來，但那一頁讀到別處",
    (w, a) => {
      const page = get(
        a,
        "SELECT id FROM knowledge_pages WHERE slug = 'architecture' AND project_id = ?",
        w.project(a, "P").id,
      ).id;
      const [first, second] = a.store.db
        .prepare("SELECT id FROM sessions WHERE idempotency_key LIKE 'P-%' ORDER BY completed_at")
        .all()
        .map(({ id }) => id);
      // 產品的刪除會把游標清空並記下；這裡直接放成刪除後、那一頁又讀到 second 的樣子。
      a.store.db
        .prepare(
          "UPDATE knowledge_pages SET checked_through_session_id = NULL, covered_through_session_id = ? WHERE id = ?",
        )
        .run(second, page);
      a.store.db
        .prepare(
          "INSERT OR REPLACE INTO cleared_refs VALUES ('knowledge_pages', ?, 'checked_through_session_id', ?, NULL)",
        )
        .run(page, first);
      whole.putBack(a.store.db);
      const at = get(a, "SELECT checked_through_session_id AS c FROM knowledge_pages WHERE id = ?", page).c;
      return [at !== null, `游標：${at === null ? "未知" : "回到舊的位置"}`];
    },
  ],
  [
    "wrong",
    "no comparison after the write",
    "匯入時遮蔽了檔案的內容",
    (w, a, b) => {
      const id = get(a, "SELECT id FROM sessions WHERE idempotency_key = 'P-session-1'").id;
      w.edit(a, (s) =>
        s.db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Set password=${"hunter2hunter2"} first`, id),
      );
      const file = w.export(a);
      const row = file.bundle.tables.sessions.find((each) => each.id === id);
      row.title = `Set password=${"hunter2hunter2"} first`;
      w.import(b, file);
      const [x, y] = [a, b].map((m) => ({
        title: titleOf(m, "P-session-1"),
        vv: get(m, "SELECT vv FROM row_versions WHERE id = ?", id).vv,
      }));
      return [
        y.title !== row.title && Object.keys(JSON.parse(y.vv)).length === Object.keys(JSON.parse(x.vv)).length,
        `B 寫下「${y.title}」，版本${x.vv.length === y.vv.length ? "和沒遮蔽的那份相同" : "多一次"}`,
      ];
    },
  ],
  [
    "wrong",
    "a withdrawal is not merged",
    "一台撤回確認，另一台原本就有那筆確認",
    (w, a, b) => {
      const id = noteId(a, "P-note-1");
      w.edit(a, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, confirm: true }));
      send(w, a, b);
      w.edit(a, (s) => s.knowledgeService.withdrawConfirmation(w.project(a, "P").id, id, "2000-01-01T00:00:00.000Z"));
      send(w, a, b);
      const at = [a, b].map((m) => get(m, "SELECT last_confirmed_at AS at FROM knowledge WHERE id = ?", id).at);
      return [
        at[0] !== null || at[1] !== null,
        `撤回之後 A ${at[0] ? "還有確認" : "沒有確認"}、B ${at[1] ? "還有確認" : "沒有確認"}`,
      ];
    },
  ],
  [
    "wrong",
    "take back keeps what went with it",
    "刪專案、用舊檔取回、再刪、收到別台後來的報告（種子 1029）",
    (w, a, b) => {
      const drop = () => {
        const { id, name } = w.project(b, "Q");
        w.edit(b, (s) => s.deleteProject(id, name), { deletes: `project ${id}` });
        return id;
      };
      const old = w.export(a);
      const source = get(a, "SELECT id FROM sessions WHERE idempotency_key = 'Q-session-1'").id;
      w.edit(a, (s) => report(s, undefined, [source]));
      const { id } = get(
        a,
        "SELECT id FROM report_summaries WHERE source_session_ids_json LIKE '%' || ? || '%'",
        source,
      );
      send(w, a, b);
      w.takeBack(b, old, drop());
      drop();
      send(w, a, b);
      const here = get(b, "SELECT 1 AS n FROM report_summaries WHERE id = ?", id) !== undefined;
      return [!here, `第二次刪專案時不在 B 的報告：${here ? "收得到" : "被第一次的紀錄擋下"}`];
    },
  ],
  [
    "off",
    "answer",
    "兩台各回答一次同一題",
    (w, a, b) => {
      const old = noteId(a, "P-note-1");
      const next = w.edit(a, (s) => knowledge(s, w.roots.P, "next", { supersedesId: old })).id;
      w.edit(b, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: old, body: "Changed on B" }));
      const list = send(w, a, b);
      send(w, a, b, { choices: new Map([...list.keys()].map((key) => [key, "local"])) });
      send(w, b, a);
      archive(w, a, next);
      archive(w, b, old);
      const lists = [send(w, a, b), send(w, b, a)];
      const left = [a, b].map(
        (m) =>
          m.store.db
            .prepare("SELECT count(*) AS n FROM knowledge WHERE id IN (?, ?) AND status = 'active'")
            .get(old, next).n,
      );
      return [
        left.some((n, i) => n === 0 && lists[i === 0 ? 1 : 0].size === 0),
        `兩台啟用中的版本 ${left}，列出 ${lists.map((l) => l.size)}`,
      ];
    },
  ],
  [
    "off",
    "put back",
    "請求後來做完",
    (w, a, b) => {
      const asked = w.edit(a, (s) => s.requestAgentReview({ projectRoot: w.roots.P, idempotencyKey: "r" })).request.id;
      w.edit(a, (s) => {
        const [item] = s.getAgentReviewContext({ requestId: asked }).items;
        return expect(
          s.submitAgentReviewVerdicts({
            requestId: asked,
            idempotencyKey: "one",
            verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Agent." }],
          }),
          "agent_review_verdicts_submitted",
        );
      });
      send(w, a, b);
      w.edit(a, (s) =>
        s.submitAgentReviewVerdicts({ requestId: asked, idempotencyKey: "rest", verdicts: [], complete: true }),
      );
      send(w, a, b);
      const row = get(
        b,
        "SELECT review_request_id AS r, (SELECT count(*) FROM agent_review_requests WHERE id = ?) AS here FROM session_decisions WHERE reviewed_by = 'agent'",
        asked,
      );
      return [row.here === 1 && row.r === null, `B 有那筆請求：${row.here}，決策的引用：${row.r ? "有" : "空的"}`];
    },
  ],
  [
    "off",
    "report merge",
    "同一筆確認，兩台升級時各補了不同的「看過的反駁」",
    (w, a, b) => {
      const id = noteId(a, "P-note-1");
      w.edit(a, (s) => finalize(s, w.roots.P, "against", { contradictedKnowledgeIds: [id] }));
      w.edit(a, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, confirm: true }));
      send(w, a, b);
      b.store.db.prepare("UPDATE knowledge_feedback SET seen_json = '[]' WHERE kind = 'manual_confirm'").run();
      for (let i = 0; i < 2; i += 1) {
        send(w, a, b);
        send(w, b, a);
      }
      const seen = [a, b].map(
        (m) =>
          JSON.parse(get(m, "SELECT seen_json AS s FROM knowledge_feedback WHERE kind = 'manual_confirm'").s).length,
      );
      return [seen[0] !== seen[1], `互匯兩輪後 A 看過 ${seen[0]} 筆、B 看過 ${seen[1]} 筆`];
    },
  ],
];
let wrong = 0;
for (const [index, [kind, variant, name, run]] of SCENES.entries()) {
  const out = [];
  for (const broken of [false, true]) {
    whole.wrong.clear();
    whole.off.clear();
    if (broken) whole[kind].add(variant);
    clock.now = Date.UTC(2030, 0, 1);
    const w = new World(`s${index}${broken}`, 2);
    const [a, b] = w.machines;
    try {
      seed(w);
      send(w, a, b);
      for (const label of ["P", "Q"]) b.store.updateProject(w.project(b, label).id, { status: "tracked" });
      out.push(run(w, a, b));
    } catch (error) {
      out.push([true, `停下：${error.stack.split("\n").slice(0, 3).join(" | ").slice(0, 300)}`]);
    }
    w.close();
  }
  const fits = !out[0][0] && out[1][0];
  if (!fits) wrong += 1;
  console.log(`${fits ? "ok " : "BAD"} ${name}\n      對：${out[0][1]}\n      ${kind} "${variant}"：${out[1][1]}`);
}
console.log(`${SCENES.length} 個情境，${wrong} 個不符`);
process.exitCode = wrong ? 1 : 0;
