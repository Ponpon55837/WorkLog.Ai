// 第 5 節：已列為限制的項目，合起來之後有沒有變嚴重。每一條跑兩次：現在的產品（WHOLE_TODAY=1，另一個行程）、採用的式子。
// node run-limits.mjs [名稱的一部分]。結束碼 1 = 有一條比現在的產品或比素材寫的嚴重。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { derive } from "./confirm.mjs";
import { TODAY } from "./lab.mjs";
import { expect, finalize, knowledge, report, seed } from "./operations.mjs";
import { World } from "./world.mjs";

const get = (m, sql, ...v) => m.store.db.prepare(sql).get(...v);
const count = (m, table) => get(m, `SELECT count(*) AS n FROM ${table}`).n;
const session = (m, key) => get(m, "SELECT id FROM sessions WHERE idempotency_key = ?", key)?.id;
const send = (w, from, to, more) => w.import(to, w.export(from), more);
const notes = (list) => [...list.keys()].filter((key) => key.startsWith("knowledge ")).length;
const status = (w, m, id, value) =>
  w.edit(m, (s) =>
    expect(s.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, status: value }), "knowledge_updated"),
  );
const shown = (m, ids) =>
  ids
    .map((id) => {
      const row = get(m, "SELECT status FROM knowledge WHERE id = ?", id);
      return row ? Number(row.status === "active") : "-";
    })
    .join("");
/** 每一條回傳 [看到的文字, 嚴重程度的數字]；第二個行程的數字拿來比。 */
const LIMITS = {
  "同一筆有兩個取代者，兩台各封存一個": {
    was: 1,
    run(w, a, b) {
      const o = w.edit(a, (s) => knowledge(s, w.roots.P, "O")).id;
      send(w, a, b);
      const [n, m] = [
        [a, "N"],
        [b, "M"],
      ].map(([x, name]) => w.edit(x, (s) => knowledge(s, w.roots.P, name, { supersedesId: o })).id);
      const all = [o, n, m];
      let listed = notes(send(w, a, b)) + notes(send(w, b, a));
      const before = [a, b].map((x) => shown(x, all)).join(" ");
      status(w, a, n, "archived");
      status(w, b, m, "archived");
      listed += notes(send(w, a, b)) + notes(send(w, b, a));
      const after = [a, b].map((x) => shown(x, all)).join(" ");
      return [`${before} → ${after}，列出 ${listed}；三筆的內文都在`, Number(!after.includes("1") && listed === 0)];
    },
  },
  "三台七步，沒有人在回答題目": {
    computers: 3,
    was: 1,
    run(w, a, b, c) {
      const o = w.edit(a, (s) => knowledge(s, w.roots.P, "O")).id;
      const n = w.edit(a, (s) => knowledge(s, w.roots.P, "N", { supersedesId: o })).id;
      const all = [o, n];
      status(w, a, n, "archived");
      send(w, a, b);
      send(w, a, c);
      status(w, a, o, "active");
      status(w, b, n, "active");
      const lists = [send(w, a, c)];
      const before = [a, b, c].map((x) => shown(x, all)).join(" ");
      status(w, a, o, "archived");
      lists.push(send(w, b, a));
      status(w, b, n, "archived");
      lists.push(send(w, c, b));
      const { rounds } = w.settle();
      const after = [a, b, c].map((x) => shown(x, all)).join(" ");
      const listed = lists.reduce((sum, list) => sum + notes(list), 0);
      return [
        `${before} → ${after}，列出 ${listed}，互匯 ${rounds} 輪後不動`,
        Number(!after.includes("1") && listed === 0),
      ];
    },
  },
  "舊的刪除紀錄只有專案 ID（檔案是自己的）": {
    was: 3,
    run(w, a) {
      const { id: q, name } = w.project(a, "Q");
      w.edit(a, (s) => expect(report(s, undefined, [session(a, "Q-session-1")]), "report_summary_saved"));
      const file = w.export(a);
      const before = rowsOf(a);
      w.edit(a, (s) => s.deleteProject(q, name), { deletes: `project ${q}` });
      const left = rowsOf(a);
      if (!TODAY) a.store.db.prepare("DELETE FROM deletion_record WHERE tbl <> 'projects'").run();
      w.import(a, file);
      const back = [...rowsOf(a)].filter(([t, n]) => n > left.get(t)).map(([t, n]) => `${t} ${n - left.get(t)}`);
      return [
        `刪掉 ${[...before].reduce((s, [t, n]) => s + n - left.get(t), 0)} 列，回來：${back.join("、") || "沒有"}`,
        back.length,
      ];
    },
  },
  "舊的刪除紀錄，對方的專案 ID 不同": {
    own: true,
    // 素材 62／0：全部回來。這裡看是不是也只有「全部回來」，沒有多壞。
    was: Infinity,
    run(w, a, b) {
      w.edit(a, (s) => finalize(s, w.roots.Q, "mine"));
      send(w, a, b);
      const { id: q, name } = w.project(a, "Q");
      const file = w.export(b);
      w.edit(a, (s) => s.deleteProject(q, name), { deletes: `project ${q}` });
      if (!TODAY) a.store.db.prepare("DELETE FROM deletion_record WHERE tbl <> 'projects'").run();
      w.import(a, file);
      return [`刪掉的 Session ${session(a, "mine") ? "回來" : "沒有回來"}`, Number(session(a, "mine") !== undefined)];
    },
  },
  "別台的跨專案報告提到已刪的 Session": {
    was: 1,
    run(w, a, b) {
      const id = session(a, "Q-session-1");
      w.edit(b, (s) => expect(report(s, undefined, [id, session(b, "P-session-1")]), "report_summary_saved"));
      w.edit(a, (s) => s.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }));
      w.edit(a, (s) => s.deleteSession(id), { deletes: "alone" });
      send(w, b, a);
      const one = get(a, "SELECT * FROM report_summaries");
      return [
        `報告${one ? "進來" : "沒有進來"}，${JSON.stringify(one ?? {}).includes(id) ? "提到" : "沒提到"}已刪的 Session；Session ${session(a, "Q-session-1") ? "回來" : "沒有回來"}`,
        Number(JSON.stringify(one ?? {}).includes(id)) + 5 * Number(session(a, "Q-session-1") !== undefined),
      ];
    },
  },
  "C4′ 升級前清空、沒有紀錄、那一列升級前又改過": {
    was: 1,
    run(w, a, b) {
      const { id, s } = get(b, "SELECT id, session_id AS s FROM knowledge WHERE idempotency_key = 'P-note-1'");
      const by = w.edit(a, (x) => finalize(x, w.roots.P, "used", { appliedKnowledgeIds: [id] })).id;
      send(w, a, b);
      for (const gone of [s, by]) {
        w.edit(b, (x) => x.setSessionVoid({ sessionId: gone, voided: true, reason: "Fictional." }));
        w.edit(b, (x) => x.deleteSession(gone), { deletes: "alone" });
      }
      w.edit(b, (x) => x.updateKnowledge({ projectRoot: w.roots.P, knowledgeId: id, body: "Another text." }));
      if (!TODAY) {
        b.store.db.exec("DELETE FROM cleared_refs; DELETE FROM deletion_record");
        for (const m of [a, b])
          m.store.db.prepare("UPDATE row_versions SET vv = json_object((SELECT replica FROM version_local), 1)").run();
      }
      const list = notes(send(w, b, a));
      const here = get(
        a,
        "SELECT session_id AS s, last_confirmed_session_id AS c, body FROM knowledge WHERE id = ?",
        id,
      );
      return [
        `A：來源 Session ${here.s ? "還在" : "掉了"}，最後確認 ${here.c ? "還在" : "掉了"}，列出 ${list}（內文：${here.body === "Another text." ? "B 改的" : "A 原來的"}）`,
        Number(!here.s) + Number(!here.c),
      ];
    },
  },
  "同一個 Session 先用過、人確認、又報矛盾": {
    was: 1,
    run() {
      const at = (n) => `2030-01-01T00:00:0${n}.000Z`;
      const asked = derive([
        { id: "1", session: "s", kind: "contradicted", at: at(1), seen: null },
        { id: "2", session: null, kind: "manual_confirm", at: at(2), seen: '["s"]' },
        { id: "3", session: "s", kind: "contradicted", at: at(3), seen: null },
      ]).review;
      return [
        TODAY
          ? "沒有跑（只用式子檢查；素材記錄現在的產品也不再問）"
          : `同一個 Session 第二次報矛盾：${asked ? "再問一次" : "不再問"}`,
        Number(asked === null),
      ];
    },
  },
  "三台接力，每次交接都問": {
    computers: 3,
    was: 2,
    run(w, a, b, c) {
      const id = session(a, "P-session-1");
      w.edit(a, (s) => s.updateSessionTitle({ sessionId: id, title: "From A" }));
      w.edit(b, (s) => s.updateSessionTitle({ sessionId: id, title: "From B" }));
      const asks = [];
      const relay = (from, to) => asks.push(send(w, from, to).size);
      relay(a, b);
      relay(b, c);
      relay(c, a);
      const settled = w.settle();
      return [`交接各問 ${asks.join("、")} 筆；互匯 ${settled.rounds} 輪後不動`, asks.filter((n) => n > 0).length];
    },
  },
  "升級前的列，升級後編輯": {
    was: 1,
    run(w, a, b) {
      if (!TODAY) for (const m of [a, b]) m.store.db.prepare("UPDATE row_versions SET vv = '{}'").run();
      const id = session(a, "P-session-1");
      w.edit(a, (s) => s.updateSessionTitle({ sessionId: id, title: "After the upgrade" }));
      const first = send(w, a, b, { choices: new Map() });
      const again =
        first.size > 0
          ? w.import(b, w.export(a), { choices: new Map([...first.keys()].map((key) => [key, "file"])) }).size
          : 0;
      send(w, b, a);
      w.edit(b, (s) => s.updateSessionTitle({ sessionId: id, title: "Second" }));
      const later = send(w, b, a).size;
      return [`第一次問 ${first.size} 筆，選過之後再改問 ${later} 筆`, first.size + later + Number(again > first.size)];
    },
  },
  "Session 對 Session 用完成時間比，時鐘慢一天": {
    skew: -86_400_000,
    was: 1,
    run(w, a, b) {
      const id = get(a, "SELECT id FROM knowledge WHERE idempotency_key = 'P-note-1'").id;
      w.edit(a, (s) => finalize(s, w.roots.P, "used", { appliedKnowledgeIds: [id] }));
      send(w, a, b);
      w.edit(b, (s) => finalize(s, w.roots.P, "against", { contradictedKnowledgeIds: [id] }));
      const hereB = get(b, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r;
      send(w, b, a);
      send(w, a, b);
      const both = [a, b].map((m) => get(m, "SELECT review_json AS r FROM knowledge WHERE id = ?", id).r !== null);
      return [
        `後來的反駁（那台時鐘慢一天）：B 當下${hereB ? "待複查" : "沒有待複查"}，互匯後 A ${both[0] ? "待複查" : "不必"}、B ${both[1] ? "待複查" : "不必"}`,
        Number(!both[0]),
      ];
    },
  },
};
function rowsOf(m) {
  const tables = m.store.db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all()
    .map(({ name }) => name)
    .filter(
      (name) =>
        !/^(sqlite_|.*(_fts|_trigram).*|.*search.*|import_|backup_|database_|record_|projection|agent_read|project_data_import|related_work|path_stats|deletion_record|cleared_refs|row_versions|version_local|change_|project_history|outstanding_history)/.test(
          name,
        ),
    );
  return new Map(tables.map((name) => [name, count(m, name)]));
}
const [part = "", only] = process.argv.slice(2);
const chosen = Object.entries(LIMITS).filter(([name]) => name.includes(part));
const once = ([name, { run, computers = 2, own = false, skew = 0 }], i) => {
  const w = new World(`limit-${TODAY ? "today" : "whole"}-${i}`, computers, { ownProjects: own, skew });
  return { name, w, run };
};
const results = chosen.map((entry, i) => {
  const { name, w, run } = once(entry, i);
  seed(w);
  for (const m of w.machines.slice(1)) {
    send(w, w.machines[0], m);
    for (const label of ["P", "Q"]) m.store.updateProject(w.project(m, label).id, { status: "tracked" });
  }
  try {
    const [text, bad] = run(w, ...w.machines);
    return { name, text, bad };
  } catch (error) {
    return { name, text: `產品或原型拒絕：${error.message.slice(0, 160)}`, bad: null };
  }
});
if (only === "--json") console.log(JSON.stringify(results));
else {
  const env = { ...process.env, WHOLE_TODAY: "1" };
  const today = JSON.parse(
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), part, "--json"], {
      env,
      encoding: "utf8",
      maxBuffer: 1 << 26,
    })
      .trim()
      .split("\n")
      .at(-1),
  );
  let worse = 0;
  results.forEach(({ name, text, bad }, i) => {
    const { was } = LIMITS[name];
    const isWorse = bad === null || bad > was;
    worse += Number(isWorse);
    console.log(`${isWorse ? "更糟" : "沒有變糟"}  ${name}\n   現在的產品：${today[i].text}\n   合起來之後：${text}`);
  });
  console.log(`\n${results.length} 條，變糟 ${worse}`);
  process.exitCode = worse > 0 ? 1 : 0;
}
