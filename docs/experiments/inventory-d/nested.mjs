// 盤點 d（乙）：巢狀寫入失敗時留下什麼、回報什麼原因。純 JavaScript、去重的廣度優先搜尋，不匯入產品。
//
// 交易照 packages/storage/src/sqlite-transaction.ts 重寫：外層 BEGIN IMMEDIATE、內層保存點、`lost`、提交後操作。
// 每一個會失敗的地方都是一個選擇；判準只看資料庫最後留下什麼、呼叫端收到什麼：
//   N1 回報失敗 ⟹ 零寫入                 N2 回報成功 ⟹ 寫入都在
//   N3 回報的原因＝第一個真正的原因      N4 逐筆：寫入在 ⟺ 說成功；每個送出的項目都有一個結果
//   N5 成功但有附加內容查不到 ⟹ 有標記
//
// 用法：node nested.mjs > nested.model.out
const t0 = Date.now(), LIMIT_MS = 50_000;
const NEED = Symbol("need");

class Failure extends Error {
  constructor(cause, environment) { super(cause); this.environment = environment; }
}

/** 一次重播：照 `script` 走，走到沒有答案的選擇就停下，回報那個位置的完整狀態。 */
function play(flow, mode, rule, script) {
  let at = 0;
  const committed = new Set(), events = [];
  let tx = null, outer = false, lost = null, after = [], items = [];

  const choose = (point, options) => {
    if (at < script.length) return script[at++];
    throw { [NEED]: { options, key: JSON.stringify([point, [...committed], tx && [[...tx.pending], tx.saves.map((x) => [...x])], outer, lost?.message, after.map((x) => x.name), items, events]) } };
  };
  const secondary = (what) => new Failure(`次要：${what}`, false);
  /** 一個 SQL 或一次讀取的四種結局。 */
  const statement = (point, kinds, apply) => {
    const kind = choose(point, kinds);
    if (kind === "成功") return apply?.();
    events.push([point, kind]);
    if (kind === "交易被退回") tx = null;
    throw new Failure(point, kind !== "一般錯誤");
  };
  const ALL = ["成功", "一般錯誤", "環境錯誤", "交易被退回"];
  const write = (mark) => statement(`寫入 ${mark}`, ALL, () => (tx ? tx.pending : committed).add(mark));
  const read = (point) => statement(`讀取 ${point}`, tx ? ALL : ["成功", "一般錯誤", "環境錯誤"]);

  const kept = () => {
    if (lost && !rule.forgetLost) throw lost;
    if (!tx) throw secondary("交易已不在");
  };
  function nested(operation) {
    if (!rule.forgetLost) kept();
    const mark = after.length;
    tx?.saves.push(new Set(tx.pending));
    try {
      const result = operation();
      if (!rule.forgetLost) kept();
      tx?.saves.pop();
      return result;
    } catch (error) {
      if (error[NEED]) throw error;
      if (rule.forgetLost) { if (tx) tx.pending = tx.saves.pop(); }
      else if (!tx) {
        lost ??= rule.secondaryCause ? secondary("no such savepoint") : error;
        tx = { pending: new Set(), saves: [] };
      } else if (!lost) {
        const saved = tx.saves.pop();
        if (!rule.keepFailedWrites) tx.pending = saved;
      }
      after.splice(mark);
      throw error;
    }
  }
  function transaction(name, operation) {
    if (outer) return nested(operation);
    statement(`BEGIN ${name}`, ["成功", "環境錯誤"]);
    tx = { pending: new Set(), saves: [] };
    outer = true;
    const mine = (after = []);
    let result;
    try {
      result = operation();
      if (!rule.forgetLost) kept();
      statement(`COMMIT ${name}`, ["成功", "環境錯誤"]);
      if (tx) for (const mark of tx.pending) committed.add(mark);
    } catch (thrown) {
      if (thrown[NEED]) throw thrown;
      throw lost ?? thrown;
    } finally { tx = null; outer = false; lost = null; after = []; }
    mine.forEach((operation) => operation.run());
    return result;
  }
  const afterCommit = (name, run) => (outer ? after.push({ name, run }) : run());

  /** 一筆寫入：兩個 SQL、（可選）再一層巢狀、讀回。讀回在交易內或在交易後。 */
  const record = (name, { inner = false, readAfter = rule.readAfterCommit } = {}) => {
    transaction(name, () => {
      write(`${name}.1`);
      if (inner) transaction(`${name}.inner`, () => write(`${name}.2`));
      else write(`${name}.2`);
      if (!readAfter) read(`${name} 讀回`);
    });
    if (readAfter) read(`${name} 讀回`);
  };
  const marksOf = (name) => [`${name}.1`, `${name}.2`];
  /** 逐筆迴圈：接住一般錯誤，記成這一筆失敗；環境類錯誤重丟（c1）。 */
  const batch = (names, options, before) => {
    for (const name of names) {
      try {
        before?.(name);
        record(name, options);
        items.push([name, "成功"]);
      } catch (error) {
        if (error[NEED]) throw error;
        if (error.environment && !rule.noRethrow) throw error;
        if (!rule.swallow) items.push([name, "失敗", error.message]);
      }
    }
  };
  /** 提交後的提醒：查不到不算失敗，但要留下標記。 */
  let extraLost = false, extraMarked = false;
  const reminder = (name) => afterCommit(name, () => {
    try { read(`提醒 ${name}`); } catch (error) {
      if (error[NEED]) throw error;
      events.pop();
      extraLost = true;
      if (!rule.silentReminder) extraMarked = true;
    }
  });

  let names = [], expected = [], answer;
  const body = {
    單筆: () => { expected = marksOf("a"); record("a"); },
    三層: () => { expected = [...marksOf("a"), "top"]; transaction("top", () => { write("top"); record("a", { inner: true }); }); },
    儲存: () => { expected = marksOf("a"); transaction("save", () => { record("a", { inner: true }); reminder("related"); }); },
    先認領再組裝: () => { expected = ["claim"]; write("claim"); read("組裝 context"); },
    回補: () => {
      names = ["a", "b", "c"]; expected = ["claim", "done"];
      write("claim");
      batch(names, {}, (name) => read(`${name} 之前`));
      read("剩下的項目");
      write("done");
    },
    匯入: () => { names = ["a", "b", "c"]; batch(names, { inner: true, readAfter: false }); },
  }[flow];
  try {
    // MCP 的寫入都有外層交易。store／REST 今天與設計都沒有；修正後批次與先認領的流程自己開一個。
    if (mode === "MCP" || !rule.storeWithoutOuter) transaction("外層", body); else body();
    if (mode === "MCP") {
      const composed = choose("組回條", ["成功", "未知的代碼"]);
      if (composed !== "成功" && rule.receiptThrows) { events.push(["組回條", composed]); throw new Failure("組回條", false); }
    }
    answer = { ok: true };
  } catch (error) {
    if (error[NEED]) return error[NEED];
    answer = { ok: false, cause: error.message };
  }

  const bad = [];
  if (!answer.ok) {
    if (committed.size) bad.push("N1 回報失敗，但有寫入留下");
    // 讓交易消失的第一個錯；沒有的話，是第一個沒有被接住、記成某一筆失敗的錯。
    const real = events.find(([, kind]) => kind === "交易被退回") ?? events.find(([point]) => !items.some(([, , cause]) => cause === point));
    if (answer.cause !== real?.[0]) bad.push("N3 回報的不是第一個真正的原因");
  } else {
    if (expected.some((mark) => !committed.has(mark))) bad.push("N2 回報成功，但有寫入不見");
    for (const name of names) {
      const results = items.filter(([item]) => item === name), there = marksOf(name).filter((mark) => committed.has(mark)).length;
      if (results.length !== 1) { bad.push("N4 送出的項目沒有恰好一個結果"); continue; }
      const [, status, cause] = results[0];
      if (there !== (status === "成功" ? 2 : 0)) bad.push("N4 逐筆結果與留下的寫入不符");
      if (status === "失敗" && cause !== events.find(([point]) => point.includes(`${name}.`) || point.includes(`${name} `))?.[0]) bad.push("N3 逐筆原因不是真正的原因");
    }
    if (extraLost && !extraMarked) bad.push("N5 附加內容查不到，卻沒有標記");
  }
  return { bad: [...new Set(bad)], end: JSON.stringify([answer, [...committed], items, events, extraLost, extraMarked]) };
}

const FLOWS = ["單筆", "三層", "儲存", "先認領再組裝", "回補", "匯入"];
const MODES = ["MCP", "store/REST"];

function search(flows, modes, rule, stopAtFirst = false) {
  let states = 0, depth = 0, failures = 0, ends = 0, done = true;
  const kinds = new Map(), byFlow = [];
  for (const flow of flows) for (const mode of modes) {
    const seen = new Set();
    let level = [[]], here = 0, reached = 0;
    while (level.length) {
      const next = [];
      for (const script of level) {
        if (Date.now() - t0 > LIMIT_MS) { done = false; break; }
        const at = play(flow, mode, rule, script);
        const key = at.key ?? at.end;
        if (seen.has(key)) continue;
        seen.add(key);
        if (at.options) { for (const option of at.options) next.push([...script, option]); continue; }
        ends += 1;
        if (at.bad.length) { failures += 1; here += 1; }
        for (const kind of at.bad) if (!kinds.has(kind)) kinds.set(kind, `${flow}（${mode}）：${at.end}`);
        if (stopAtFirst && at.bad.length) return { failures, kinds };
      }
      if (!done) break;
      if (next.length) reached += 1;
      level = next;
    }
    states += seen.size; depth = Math.max(depth, reached);
    byFlow.push(`${flow}（${mode}）：狀態 ${seen.size}，反例 ${here}，${done ? "走完" : "沒有走完"}，走到第 ${reached} 層`);
  }
  return { states, depth, failures, ends, kinds, done, byFlow };
}

const main = search(FLOWS, MODES, {});
console.log(`窮舉結果：反例 ${main.failures}｜狀態 ${main.states}`);
const variants = [
  ["錯版", "交易被退回後不記得，逐筆也不重丟（c0、c1 都拿掉）", { forgetLost: true, noRethrow: true }],
  ["錯版", "內層失敗時不退回保存點", { keepFailedWrites: true }],
  ["錯版", "交易被退回時回報次要的錯", { secondaryCause: true }],
  ["錯版", "逐筆錯誤接住後不記錄", { swallow: true }],
  ["錯版", "環境類錯誤照樣記成逐筆失敗（沒有 c1）", { noRethrow: true }],
  ["對照", "只拿掉「記得交易被退回」（應該是綠的：c1 的重丟也擋得住）", { forgetLost: true }],
  ["設計原文", "匯入：c1 有重丟，但 store／REST 沒有外層交易（發現 M2）", { storeWithoutOuter: true }, ["匯入"], ["store/REST"]],
  ["設計原文", "回補：迴圈與最後的讀取沒有外層交易（發現 M2、M3）", { storeWithoutOuter: true }, ["回補"], ["store/REST"]],
  ["設計原文", "先認領再組裝：store 路徑沒有外層交易（L）", { storeWithoutOuter: true }, ["先認領再組裝"], ["store/REST"]],
  ["設計原文", "組回條遇到未知代碼就丟錯（發現 M7）", { receiptThrows: true }],
  ["設計原文", "提醒查不到時沒有標記（發現 M6）", { silentReminder: true }],
  ["今天", "store／REST：讀回在交易之後（c1 會修）", { storeWithoutOuter: true, readAfterCommit: true }, ["單筆"], ["store/REST"]],
  ["今天", "MCP：讀回在交易之後，但外層交易還在（應該是綠的）", { readAfterCommit: true }, ["單筆"], ["MCP"]],
].map(([group, label, rule, flows = FLOWS, modes = MODES]) => ({ group, label, ...search(flows, modes, rule, true) }));
const wrong = variants.filter((v) => v.group === "錯版");
console.log(`錯版：紅 ${wrong.filter((v) => v.failures).length}`);
console.log(`錯版總數：${wrong.length}`);
console.log("");
console.log("主版本＝c0、c1，加上發現 M2、M3、M6、M7 的修正；設計原文的規則列在下面，各自單獨換回去。");
console.log(`${main.done ? "走完" : "沒有走完"}，走到第 ${main.depth} 層，終點 ${main.ends} 個`);
main.byFlow.forEach((line) => console.log(line));
for (const [kind, at] of main.kinds) console.log(`  反例 ${kind}｜${at}`);
console.log("");
for (const v of variants) {
  console.log(`${v.group}｜${v.failures ? "紅" : "綠"}｜${v.label}`);
  for (const [kind, at] of v.kinds) console.log(`    ${kind}\n      ${at}`);
}
console.error(`${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
