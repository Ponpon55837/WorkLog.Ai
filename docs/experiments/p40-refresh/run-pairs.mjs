// 逐對的歷史。每一段跑三次：裁定的字面、這個資料夾採用的式子、現在的產品（WHOLE_TODAY=1，另一個行程）。
// node run-pairs.mjs [名稱的一部分]。輸出的「壞」是違反不變式，後面是看到的值。結束碼 1 = 採用的式子有壞的。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TODAY, whole } from "./lab.mjs";
import { agentReview, expect, finalize, knowledge, report, seed } from "./operations.mjs";
import { World } from "./world.mjs";

const get = (m, sql, ...v) => m.store.db.prepare(sql).get(...v);
const all = (m, sql, ...v) => m.store.db.prepare(sql).all(...v);
const Q = "SELECT s.id FROM sessions s WHERE s.idempotency_key = ?";
const session = (m, key) => get(m, Q, key)?.id;
const drop = (w, m, id) => {
  w.edit(m, (s) => s.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }));
  w.edit(m, (s) => s.deleteSession(id), { deletes: "alone" });
};
const send = (w, from, to, more) => w.import(to, w.export(from), more);
const questions = (list) => [...list.keys()].map((key) => key.split(" ")[0]).join(",");
/** A 的 Agent 複查了一筆決策、請求還沒做完；請求不會離開 A，B 收到的決策指著一筆它沒有的請求。 */
const openReview = (w, a, b, key = "review") => {
  let done = 0;
  w.edit(a, (s) =>
    agentReview(s, w.roots.P, key, (item) =>
      item.itemKind === "decision" && done++ === 0
        ? { itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Agent." }
        : undefined,
    ),
  );
  const d = get(a, "SELECT id, review_request_id AS r FROM session_decisions WHERE review_request_id IS NOT NULL");
  if (!d) throw new Error("no reviewed decision");
  const list = send(w, a, b);
  return { ...d, list };
};
const PAIRS = {
  "1 清空引用的紀錄 × 人重新決定": {
    ruled: "a record outlives the person's change",
    run(w, a, b) {
      const { id, r } = openReview(w, a, b);
      w.edit(b, (s) =>
        s.reviewSessionDecision({
          projectRoot: w.roots.P,
          decisionId: id,
          reviewStatus: "rejected",
          reason: "Person.",
        }),
      );
      const list = send(w, b, a);
      const row = get(
        a,
        "SELECT review_status AS status, reviewed_by AS by, review_request_id AS request FROM session_decisions WHERE id = ?",
        id,
      );
      return [
        row.by !== "agent" && row.request !== null,
        `A 收到人的否決：${JSON.stringify({ ...row, request: row.request === r ? "Agent 的那次複查" : row.request })}，列出 ${list.size}`,
      ];
    },
  },
  "2 放回引用 × 版本配發": {
    ruled: "put back is a version",
    run(w, a, b) {
      const { id, r } = openReview(w, a, b);
      w.edit(a, (s) =>
        s.submitAgentReviewVerdicts({ requestId: r, idempotencyKey: "rest", verdicts: [], complete: true }),
      );
      send(w, a, b);
      w.edit(a, (s) =>
        s.reviewSessionDecision({
          projectRoot: w.roots.P,
          decisionId: id,
          reviewStatus: "rejected",
          reason: "Person.",
        }),
      );
      const list = send(w, a, b);
      return [list.size > 0, `只有 A 改過，B 匯入後列出 ${list.size}（${questions(list)}）`];
    },
  },
  "3 清空引用含最後確認 × 推導三欄": {
    ruled: "last confirmation is a cleared reference",
    run(w, a) {
      const id = get(a, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      let used;
      w.edit(a, (s) => (used = finalize(s, w.roots.P, "used", { appliedKnowledgeIds: [id] }).id));
      const old = w.export(a);
      drop(w, a, used);
      const sent = w.export(a).bundle.tables.knowledge.find((row) => row.id === id);
      const here = get(
        a,
        "SELECT last_confirmed_at AS at, last_confirmed_session_id AS session FROM knowledge WHERE id = ?",
        id,
      );
      return [
        sent.last_confirmed_session_id !== here.session,
        `這台：${here.session ?? "沒有確認"}；匯出檔：${sent.last_confirmed_session_id === used ? "由已刪的 Session 確認" : sent.last_confirmed_session_id}`,
        old,
      ];
    },
  },
  "4a 取回 × 單獨刪掉的 Session": {
    ruled: "take back every row of the file",
    run(w, a) {
      const file = w.export(a);
      const id = session(a, "Q-session-1");
      drop(w, a, id);
      const { id: q, name } = w.project(a, "Q");
      w.edit(a, (s) => s.deleteProject(q, name), { deletes: `project ${q}` });
      if (TODAY) w.import(a, file);
      else w.takeBack(a, file, q);
      return [
        session(a, "Q-session-1") !== undefined,
        `先單獨刪掉的 Session：${session(a, "Q-session-1") ? "跟著專案回來了" : "還是刪掉的"}`,
      ];
    },
  },
  "4b 取回 × 檔案沒有的列": {
    ruled: "take back every row of the file",
    run(w, a, b) {
      const file = w.export(a);
      w.edit(a, (s) => finalize(s, w.roots.Q, "later"));
      send(w, a, b);
      const { id: q, name } = w.project(a, "Q");
      w.edit(a, (s) => s.deleteProject(q, name), { deletes: `project ${q}` });
      if (TODAY) w.import(a, file);
      else w.takeBack(a, file, q);
      const id = session(b, "later");
      w.edit(b, (s) => s.updateSessionTitle({ sessionId: id, title: "Changed on B" }));
      send(w, b, a);
      return [
        session(a, "later") === undefined,
        `取回專案後，B 改過的 Session 進到 A：${session(a, "later") ? "有" : "沒有，也不在要人決定的列表"}`,
      ];
    },
  },
  "4c 取回 × 跟著專案刪掉的跨專案報告": {
    ruled: "take back every row of the file",
    run(w, a) {
      w.edit(a, (s) => expect(report(s, undefined, [session(a, "Q-session-1")]), "report_summary_saved"));
      const file = w.export(a);
      const { id: q, name } = w.project(a, "Q");
      w.edit(a, (s) => s.deleteProject(q, name), { deletes: `project ${q}` });
      if (TODAY) w.import(a, file);
      else w.takeBack(a, file, q);
      const n = get(a, "SELECT count(*) AS n FROM report_summaries").n;
      return [n === 0, `取回後的跨專案報告：${n} 份（刪除前 1 份）`];
    },
  },
  "5 報告只記一筆 × 取代紀錄的上層": {
    ruled: "a replacement belongs to its reports",
    run(w, a, b) {
      const make = (n) =>
        w.edit(a, (s) =>
          expect(report(s, w.project(a, "P").id, [session(a, `P-session-${n}`)]), "report_summary_saved"),
        ).summary.id;
      const v1 = make(1);
      const v2 = make(2);
      send(w, a, b);
      w.edit(b, (s) => s.deleteReportSummary(v2), { deletes: "alone" });
      const v3 = make(3);
      // B 的時鐘快一天時的 v1：不能靠建立時間讓 v3 碰巧排在前面。
      send(w, a, b);
      const links = all(b, "SELECT replaced_id AS x, replaced_by_id AS y FROM report_summary_replacements")
        .map(({ x, y }) => `${name(x)}→${name(y)}`)
        .sort()
        .join(" ");
      function name(id) {
        return { [v1]: "v1", [v2]: "v2", [v3]: "v3" }[id];
      }
      return [!links.includes("v2→v3"), `B 刪掉 v2 之後收到 v3，取代紀錄：${links}`];
    },
  },
  "6 看過的反駁寫入後不改 × 兩台各自升級": {
    ruled: "seen is never merged",
    run(w, a, b) {
      if (TODAY) return [false, "現在沒有這一欄"];
      const id = get(a, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      let x;
      w.edit(a, (s) => (x = finalize(s, w.roots.P, "against", { contradictedKnowledgeIds: [id] }).id));
      w.edit(a, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, confirm: true }));
      send(w, a, b);
      // 升級那一步補的值：A 那時有這筆反駁，B 升級時還沒收到。
      b.store.db.prepare("UPDATE knowledge_feedback SET seen_json = '[]' WHERE kind = 'manual_confirm'").run();
      for (const r of b.truth.reports.values()) if (r.kind === "manual_confirm") r.seen = [];
      let errors = 0;
      for (let i = 0; i < 2; i += 1)
        for (const [from, to] of [
          [a, b],
          [b, a],
        ]) {
          send(w, from, to);
          errors += w.last.conflicts?.length ?? w.last.conflictDetails?.length ?? 0;
        }
      const seen = [a, b].map((m) =>
        get(m, "SELECT seen_json AS s FROM knowledge_feedback WHERE kind = 'manual_confirm'").s.replace(x, "x"),
      );
      const review = [a, b].map((m) =>
        get(m, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r ? "待複查" : "已確認",
      );
      return [
        seen[0] !== seen[1],
        `互匯四次後 A ${seen[0]} ${review[0]}，B ${seen[1]} ${review[1]}，產品的衝突合計 ${errors}`,
      ];
    },
  },
  "7 升級前清空的引用 × 內容用邏輯值": {
    ruled: "an empty reference is another content",
    run(w, a, b) {
      // 升級前 B 刪過這筆 Knowledge 的 Session：欄位是空的，沒有紀錄。升級後兩台都從自己的 1 起算。
      const id = get(b, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      drop(w, b, get(b, "SELECT session_id AS s FROM knowledge WHERE id = ?", id).s);
      if (!TODAY) {
        b.store.db.exec("DELETE FROM cleared_refs");
        for (const m of [a, b])
          m.store.db.prepare("UPDATE row_versions SET vv = json_object((SELECT replica FROM version_local), 1)").run();
      }
      const list = send(w, a, b);
      const notes = [...list.keys()].filter((key) => key.startsWith("knowledge ")).length;
      return [!TODAY && notes > 0, `沒有人改過這筆 Knowledge，B 被問 ${notes} 筆`];
    },
  },
  "8 請求引用的兩套做法 × 清空引用": {
    ruled: "two rules for a request",
    run(w, a, b) {
      const { id, r } = openReview(w, a, b);
      const sent = w.export(b).bundle.tables.session_decisions.find((row) => row.id === id).review_request_id;
      const again = send(w, a, b, { strategy: "merge" });
      return [
        sent !== r || again.size > 0,
        `B 再匯出時這個引用${sent === r ? "還在" : "沒有了"}；沒有人改過，再匯一次列出 ${again.size}`,
      ];
    },
  },
  "9 旗標封存不配發 × 回答寫整題": {
    run(w, a, b) {
      const old = get(a, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      const next = w.edit(a, (s) => knowledge(s, w.roots.P, "next", { supersedesId: old })).id;
      w.edit(b, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: old, body: "Changed on B" }));
      const list = send(w, a, b);
      const heldOnB = get(b, "SELECT status FROM knowledge WHERE id = ?", old).status;
      w.edit(b, (s) => s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: next, status: "archived" }));
      const freed = get(b, "SELECT status, body FROM knowledge WHERE id = ?", old);
      const back = send(w, b, a);
      return [
        freed.body !== "Changed on B" || (!TODAY && freed.status !== "active"),
        `衝突列出 ${questions(list)}，B 先顯示 ${heldOnB}；B 封存新版後舊版 ${freed.status}、內文還在；送回 A 列出 ${questions(back) || "0"}`,
      ];
    },
  },
  "10a 專案刪除的上層規則 × 改名": {
    run(w, a, b) {
      const { id: q } = w.project(a, "Q");
      b.store.updateProject(q, { name: "Renamed on B" });
      w.edit(a, (s) => s.deleteProject(q, "Fictional Q"), { deletes: `project ${q}` });
      send(w, b, a);
      return [w.project(a, "Q") !== undefined, `B 改名後送來：專案${w.project(a, "Q") ? "回來了" : "沒有回來"}`];
    },
  },
  "10b 專案刪除的上層規則 × 換根": {
    run(w, a, b) {
      const { id: q } = w.project(a, "Q");
      w.edit(a, (s) => s.deleteProject(q, "Fictional Q"), { deletes: `project ${q}` });
      b.store.updateProjectLocation(q, `${w.folder}`.replace(/\/[^/]*$/, `/moved-${w.name}`), true);
      const before = get(a, "SELECT count(*) AS n FROM sessions").n;
      send(w, b, a);
      const after = get(a, "SELECT count(*) AS n FROM sessions").n;
      return [after > before, `B 換資料夾後送來：回來 ${after - before} 筆 Session`];
    },
  },
  "10c 刪兩次、兩台各自登記、再取回": {
    own: true,
    run(w, a, b) {
      send(w, b, a);
      const mine = w.project(b, "Q").id;
      const file = w.export(b);
      const remove = () => {
        const p = w.project(b, "Q");
        w.edit(b, (s) => s.deleteProject(p.id, p.name), { deletes: `project ${p.id}` });
      };
      remove();
      w.edit(a, (s) => finalize(s, w.roots.Q, "between"));
      send(w, a, b);
      const between = w.project(b, "Q") !== undefined;
      if (between) remove();
      if (TODAY) w.import(b, file);
      else w.takeBack(b, file, mine);
      w.edit(a, (s) => finalize(s, w.roots.Q, "after"));
      send(w, a, b);
      const came = session(b, "after") !== undefined;
      // 出口：檔案裡那個 ID 也取回一次。
      if (!came) w.takeBack(b, w.export(a), w.project(a, "Q").id);
      const exit = came ? "" : `；用 A 的檔再取回一次後${session(b, "after") ? "進得來" : "還是進不來"}`;
      return [
        !came,
        `A 用自己的 ID 登記同一個專案，刪除後${between ? "空的專案跟著新的 Session 回來過" : "沒有回來"}；B 取回後，A 新的 Session ${came ? "進得來" : "進不來"}${exit}`,
      ];
    },
  },
  "11 還原備份 × 換作者": {
    run(w, a, b) {
      const id = session(a, "P-session-1");
      w.backup(a);
      w.edit(a, (s) => s.updateSessionTitle({ sessionId: id, title: "Before the restore" }));
      send(w, a, b);
      w.restore(a, a.backups[0]);
      w.edit(a, (s) => s.updateSessionTitle({ sessionId: id, title: "After the restore" }));
      const list = send(w, a, b);
      const title = get(b, "SELECT title FROM sessions WHERE id = ?", id).title;
      return [title !== "Before the restore" && list.size === 0, `B 的標題：${title}，列出 ${list.size}`];
    },
  },
  "12 還原備份 × 刪除紀錄": {
    run(w, a, b) {
      const id = session(a, "P-session-1");
      w.backup(a);
      drop(w, a, id);
      w.restore(a, a.backups[0]);
      const back = session(a, "P-session-1") !== undefined;
      w.edit(a, (s) => s.updateSessionTitle({ sessionId: id, title: "After the restore" }));
      send(w, a, b);
      const title = get(b, "SELECT title FROM sessions WHERE id = ?", id).title;
      return [
        title !== "After the restore",
        `還原後 Session ${back ? "回來（裁定：提醒，不攔截）" : "沒有回來"}；之後的編輯進到 B：${title}`,
      ];
    },
  },
  "13 檢查游標放回 × 進度不取最大值": {
    run(w, a, b) {
      const last = w.edit(a, (s) => finalize(s, w.roots.P, "checked")).id;
      send(w, a, b);
      const read = a.store.getKnowledgePageContext({ projectRoot: w.roots.P, slug: "architecture" });
      w.edit(a, (s) =>
        s.markKnowledgePageChecked({
          projectRoot: w.roots.P,
          slug: "architecture",
          throughSessionId: last,
          reviewToken: read.reviewToken,
        }),
      );
      const at = (m) =>
        get(
          m,
          "SELECT checked_through_session_id AS c FROM knowledge_pages WHERE slug = 'architecture' AND project_id = ?",
          w.project(m, "P").id,
        ).c;
      send(w, a, b);
      return [
        at(a) !== last,
        `A 檢查到最新，B ${at(b) === last ? "跟著前進" : at(b) === null ? "未知" : "留在自己的進度"}`,
      ];
    },
  },
  "14 選定 × 清空引用": {
    run(w, a, b) {
      const { id } = openReview(w, a, b);
      w.edit(b, (s) =>
        s.reviewSessionDecision({
          projectRoot: w.roots.P,
          decisionId: id,
          reviewStatus: "rejected",
          reason: "Person.",
        }),
      );
      w.edit(a, (s) =>
        s.reviewSessionDecision({
          projectRoot: w.roots.P,
          decisionId: id,
          reviewStatus: "confirmed",
          reason: "Another person.",
        }),
      );
      const list = send(w, b, a);
      if (TODAY) return [list.size === 0, `列出 ${list.size}`];
      send(w, b, a, { choices: new Map([...list.keys()].map((key) => [key, "file"])) });
      const back = send(w, a, b);
      const rows = [a, b].map((m) => get(m, "SELECT review_status AS s FROM session_decisions WHERE id = ?", id).s);
      return [
        list.size !== 1 || back.size > 0 || rows[0] !== rows[1],
        `列出 ${list.size}，A 選檔案後送回 B 列出 ${back.size}，兩台 ${rows}`,
      ];
    },
  },
  "15 作廢後刪除 × 推導三欄": {
    run(w, a, b) {
      const id = get(a, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      let x;
      w.edit(a, (s) => (x = finalize(s, w.roots.P, "against", { contradictedKnowledgeIds: [id] }).id));
      send(w, a, b);
      const asked = get(b, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r !== null;
      drop(w, a, x);
      const review = [a, b].map((m) =>
        get(m, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r ? "待複查" : "不必",
      );
      send(w, b, a);
      const after = get(a, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r ? "待複查" : "不必";
      return [
        !asked || (!TODAY && after !== "不必"),
        `A 刪掉反駁的 Session 後 A ${review[0]}、B ${review[1]}；B 送來後 A ${after}`,
      ];
    },
  },
  "16 檢查游標的紀錄 × 換上對方的內文": {
    ruled: "a stale cursor record stays",
    run(w, a, b) {
      const last = w.edit(a, (s) => finalize(s, w.roots.P, "last")).id;
      send(w, a, b);
      const { id: project } = w.project(a, "P");
      w.edit(a, (s) => {
        const { reviewToken } = s.getKnowledgePageContext({ projectRoot: w.roots.P, slug: "architecture" });
        return s.markKnowledgePageChecked({
          projectRoot: w.roots.P,
          slug: "architecture",
          throughSessionId: last,
          reviewToken,
        });
      });
      drop(w, a, last);
      const page = get(b, "SELECT id FROM knowledge_pages WHERE slug = 'architecture' AND project_id = ?", project).id;
      w.edit(b, (s) =>
        s.updateKnowledgePage({
          pageId: page,
          title: "Page on B",
          sections: [{ heading: "Fictional", content: "Text on B", sourceSessionIds: [session(b, "P-session-1")] }],
        }),
      );
      const file = w.export(b);
      const records = () =>
        TODAY ? 0 : get(a, "SELECT count(*) AS n FROM cleared_refs WHERE col = 'checked_through_session_id'").n;
      w.import(a, file);
      const first = records();
      w.import(a, file);
      return [first !== records(), `同一份檔第一次匯入後游標的紀錄 ${first} 筆、第二次之後 ${records()} 筆`];
    },
  },
};
const one = (name, { run, ruled, own }, literal) => {
  whole.asRuled.clear();
  if (literal) whole.asRuled.add(ruled);
  const w = new World(`p${name.replaceAll(/\W/g, "")}${literal ? "r" : ""}${TODAY ? "t" : ""}`, 2, {
    ownProjects: own,
  });
  w.name = name.replaceAll(/\W/g, "");
  const [a, b] = w.machines;
  try {
    seed(w);
    send(w, a, b);
    for (const label of ["P", "Q"]) b.store.updateProject(w.project(b, label).id, { status: "tracked" });
    const [bad, text] = run(w, a, b);
    return {
      bad: Boolean(bad),
      text,
      faults: TODAY ? [] : [...w.faults].map(([kind, list]) => `${kind}: ${list[0].slice(0, 160)}`),
    };
  } catch (error) {
    return { bad: true, text: `停下：${error.stack.split("\n").slice(0, 3).join(" | ").slice(0, 400)}`, faults: [] };
  } finally {
    w.close();
  }
};
const chosen = Object.entries(PAIRS).filter(([name]) => name.includes(process.argv[2] ?? ""));
if (TODAY) console.log(JSON.stringify(Object.fromEntries(chosen.map(([name, pair]) => [name, one(name, pair)]))));
else {
  const today = JSON.parse(
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
      env: { ...process.env, WHOLE_TODAY: "1" },
      maxBuffer: 1 << 28,
    }),
  );
  const show = (label, { bad, text, faults }) =>
    console.log(
      `   ${bad ? "壞" : "好"} ${label}：${text}${faults.length ? `\n        真值：${faults.join("\n        ")}` : ""}`,
    );
  let red = 0;
  for (const [name, pair] of chosen) {
    console.log(name);
    show("現在的產品", today[name]);
    if (pair.ruled) show("裁定的字面", one(name, pair, true));
    const now = one(name, pair, false);
    red += now.bad || now.faults.length > 0;
    show("採用的式子", now);
  }
  console.log(`\n${chosen.length} 對，採用的式子壞 ${red}`);
  process.exitCode = red ? 1 : 0;
}
