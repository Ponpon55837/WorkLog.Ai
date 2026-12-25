// 隨機歷史種子 1029 的最小情境：刪專案 → 用不含那份報告的舊檔取回 → 再刪專案 → 收到別台的那份報告。node run-take-back.mjs
// 裁定 1 的字面：取回只刪專案那一筆，讀取時看 with_project 在不在紀錄裡 ⟹ 第二次刪專案時，第一次留下的紀錄又生效，擋下第二次刪除時不在本機的列。
// 另一種寫法（trial）：取回時連 with_project = 那個專案的一起刪，讀取只看自己在不在紀錄裡 ⟹ 每次刪除只對當時在本機的列有效。
import { whole } from "./lab.mjs";
import { report, seed } from "./operations.mjs";
import { clock, World } from "./world.mjs";
const TRIAL = "take back forgets what went with it";
for (const trial of [false, true]) {
  whole.trial.clear();
  if (trial) whole.trial.add(TRIAL);
  clock.now = Date.UTC(2030, 0, 1);
  const w = new World(`take-back-${trial}`, 2);
  const [a, b] = w.machines;
  const drop = () => {
    const q = w.project(b, "Q");
    w.edit(b, (s) => s.deleteProject(q.id, q.name), { deletes: `project ${q.id}` });
    return q.id;
  };
  seed(w);
  const old = w.export(a);
  const { id: sessionId } = a.store.db.prepare("SELECT id FROM sessions WHERE idempotency_key = 'Q-session-1'").get();
  w.edit(a, (s) => report(s, undefined, [sessionId]));
  const { id } = a.store.db
    .prepare("SELECT id FROM report_summaries WHERE source_session_ids_json LIKE '%' || ? || '%' ORDER BY rowid DESC")
    .get(sessionId);
  const there = () => (b.store.db.prepare("SELECT 1 FROM report_summaries WHERE id = ?").get(id) ? "有" : "沒有");
  const record = () =>
    JSON.stringify(
      b.store.db.prepare("SELECT with_project IS NOT NULL AS withProject FROM deletion_record WHERE id = ?").get(id) ??
        "沒有紀錄",
    );
  w.import(b, w.export(a));
  const steps = [`收到：${there()}`];
  const q = drop();
  steps.push(`刪專案：${there()}（${record()}）`);
  w.takeBack(b, old, q);
  steps.push(`用舊檔取回：${there()}（${record()}）`);
  drop();
  steps.push(`再刪：${there()}（${record()}）`);
  w.import(b, w.export(a));
  steps.push(`收到 A 的檔案：${there()}`);
  console.log(`${trial ? "另一種寫法" : "裁定的字面"}：${steps.join(" → ")}`);
  w.close();
}
