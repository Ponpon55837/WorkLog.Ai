// Two processes (the App and an Agent's MCP server) on one database, for the candidate requests: each call reads the
// status outside its transaction and writes inside it, as knowledge-candidates.ts does. `claimIf` is what design step 4
// adds; `submitIf` is what no step adds. The unique index is the one of design section 3.
import { clone, report } from "./engine.mjs";

const OPEN = ["pending", "processing", "failed"];

const model = (flags) => {
  const claimIf = !flags.claimWithoutCondition;
  const submitIf = flags.submitIf ?? false;
  const next = (state) => {
    const out = [];
    const step = (name, change) => {
      const after = clone(state);
      change(after);
      out.push([name, after]);
    };
    if (!state.rows.some(({ st }) => OPEN.includes(st)) && state.rows.length < 2)
      step(`建立 ${state.rows.length + 1}`, (after) => void after.rows.push({ st: "pending", batches: 0 }));
    state.process.forEach((waiting, p) => {
      const who = ["甲", "乙"][p];
      if (waiting === null) {
        state.rows.forEach(({ st }, i) => {
          if (!OPEN.includes(st)) return;
          const calls = ["認領", "提交", ...(flags.cancelWithoutCondition ? ["取消"] : [])];
          for (const call of calls) step(`${who}${call} ${i + 1}：讀到可做`, (after) => void (after.process[p] = [call, i]));
          if (!flags.cancelWithoutCondition) step(`${who}取消 ${i + 1}（交易內重查）`, (after) => void (after.rows[i].st = "cancelled"));
          if (st === "processing") step(`${who}逾時 ${i + 1}`, (after) => void (after.rows[i].st = "failed"));
        });
        return;
      }
      const [call, i] = waiting;
      step(`${who}${call} ${i + 1}：寫入`, (after) => {
        after.process[p] = null;
        const row = after.rows[i];
        const open = OPEN.includes(row.st);
        if (call === "取消") row.st = "cancelled";
        else if (call === "認領") {
          if (claimIf && !open) return;
          if (!open && after.rows.some(({ st }, other) => other !== i && OPEN.includes(st))) after.failed = true;
          else row.st = "processing";
        } else if (open || !submitIf) Object.assign(row, { st: "completed", batches: Math.min(row.batches + 1, 2) });
      });
    });
    return out;
  };
  const check = (state, before) => {
    const bad = [];
    state.rows.forEach((row, i) => {
      const was = before.rows[i];
      if (was?.st === "completed" && row.st !== "completed") bad.push("完成的變回未完成");
      if (was?.st === "cancelled" && row.st !== "cancelled") bad.push("本機取消後又被改成別的狀態");
      if (row.batches > 1) bad.push("一筆請求收了兩批候選");
      if (row.batches > 0 && row.st !== "completed") bad.push("有產出卻停在未完成");
    });
    if (state.rows.filter(({ st }) => OPEN.includes(st)).length > 1) bad.push("一個範圍兩筆進行中");
    if (state.failed) bad.push("撞到唯一索引而丟出錯誤");
    return bad;
  };
  return { roots: [["空的", { rows: [], process: [null, null] }]], next, check, key: JSON.stringify };
};

report(import.meta.url, model, { wrong: ["claimWithoutCondition", "cancelWithoutCondition"], repairs: [["submitIf"]] });
