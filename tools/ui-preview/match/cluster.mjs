// 把逐條差異收成根因。用法：node cluster.mjs <diff.json> <產品 apps/web/src 路徑> [輸出.md]
// 群的鍵＝畫面無關的元素種類（成品的 tag＋最近的 class）＋差的屬性＋差值。樣式寫在哪一行用 class 名稱回頭找。
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [file, src, out] = process.argv.slice(2);
const rows = JSON.parse(readFileSync(file, "utf8"));
const whereCache = new Map();
const where = (owner) => {
  if (!owner) return "（沒有 class，找不到）";
  if (!whereCache.has(owner)) {
    let hit = "";
    try { hit = execFileSync("grep", ["-rnE", `\\.${owner}(\\b|[^-_a-zA-Z0-9])[^;]*\\{|^\\.${owner}$|\\.${owner},`, src, "--include=*.vue", "--include=*.css"], { encoding: "utf8" }).split("\n")[0]; } catch { /* 沒找到 */ }
    whereCache.set(owner, hit ? hit.split(":").slice(0, 2).join(":").replace(src, "apps/web/src") : `（.${owner} 找不到樣式規則）`);
  }
  return whereCache.get(owner);
};
// 只在一邊的文字、控制項、圖示：先用下面的表歸因（資料、切法、既有功能、已裁定），表外的才算未歸因
const ONLY = [
  [/^「?(第 \d+ 筆，共 \d+ 筆|\d+|\d+ 筆|\d+ 到 \d+，共 \d+ 筆|第 \d+ 版|今天|昨天|剛剛|今天 \d\d:\d\d|\d\d:\d\d|12\/19|\d+ 筆工作)」?$/, "資料：筆數、版本、時間不同（合成資料的存入時間是量測當下）"],
  [/搜尋工作、知識或頁面|跳到內容/, "切法：成品的搜尋框是按鈕加一段字、另有跳到內容連結；定案是輸入框"],
  [/每頁 \d+ 筆|查看全部|可能相關|前一週|後一週|上一筆|下一筆|整頁閱讀|上一章|下一章/, "已裁定不算差異或按鈕名稱只差按鍵提示"],
  [/當時的理由|客服信有四成/, "資料拿不到：決策沒有理由欄位"],
  [/知識可能過時|購物車放在瀏覽器|知識候選|重複事件一律|昨天的工作改了|從一次修正整理/, "合成資料沒做出：知識過時與今天頁的候選列"],
  [/決策|慣例|事實|注意|技術決策|可重用模式|注意事項/, "字串：知識種類名稱（定案 決策／慣例／事實／注意）"],
  [/快寫滿|字數用了|有新資料|來源要核對/, "合成資料沒做出：知識頁狀態（快寫滿、有新資料、來源要核對）"],
  [/圖表|證據|Git 與來源|決策從哪裡來|關聯的工作|過程紀錄|時間與執行|哪些 Agent 讀過|是哪些工作回報的|變更歷史|版本紀錄|敏感資訊/, "已裁定＋資料：歷程的收合段落在內文後面，且合成資料沒有圖表、證據、過程紀錄"],
  [/新增 \d 則 Knowledge|^「?· ?·?」?$|^「?(海灣書店|雲雀行事曆|潮汐命令列)」?$/, "清單第二行的組成：定案是「專案 · 第一句」一段字，成品是專案、新增知識數、摘要全文分開的幾段"],
  [/ · /, "清單第二行的組成：定案是「專案 · 第一句」一段字，成品是專案、新增知識數、摘要全文分開的幾段"],
  [/最後存入|\/Users\/demo|agreed-fictional|說明|線上書店|128 筆|3 筆工作少了|資料夾不在這台|已暫停|記錄中|Git checkout|刪掉它的/, "資料：管理頁（路徑、說明、筆數、暫停狀態；說明與缺分支筆數拿不到）"],
  [/忽略/, "既有功能：記錄狀態的「忽略」"],
  [/Agent 整理|2026\/12\/25|跳到含這一天/, "報告：整理時間與日期欄的寫法"],
  [/問題|檢查位置|怎麼運作？|？」?$/, "知識頁：成品顯示頁面的問題與檢查位置（既有功能），清單第二行寫問題而不是第一句"],
  [/1 小時 35 分|未回報|Claude|feature\/login-code/, "資料與字串：花了（分／分鐘）、執行（沒有回報用戶端）"],
];
ONLY.push(
  [/還有 \d+ 件沒做完|最近留下/, "已裁定不算差異：同專案多項併成一列"],
  [/看是哪一條|沒完成過時檢查/, "合成資料沒做出：過時檢查沒完成的提示"],
  [/帳號沒有密碼|庫存從倉儲|每塊各有校驗碼|顧客只需要信箱|^「?[^，。]{4,30}」?$/, "內容不同：清單第二行（定案第一句、成品全文或問題）或合成資料沒有的標題"],
);
const TEXTY = /^「.*[。，；].*」$/;
const groups = new Map();
const add = (key, row, cause, where_) => {
  if (!groups.has(key)) groups.set(key, { key, n: 0, screens: new Set(), cause, where: where_, samples: [] });
  const g = groups.get(key);
  g.n += 1; g.screens.add(row.screen);
  if (g.samples.length < 3) g.samples.push(`${row.el} ${row.a}→${row.p}`.slice(0, 90));
};
let unattributed = 0;
for (const r of rows) {
  const only = /只在/.test(r.kind);
  if (only) {
    const text = String(r.el);
    if (r.screen === "graph") { add("只在一邊｜資料：關聯頁定案用另一組資料（16 條脈絡），同一資料庫做不出來", r, "資料", "—"); continue; }
    const rule = ONLY.find(([re]) => re.test(text.replace(/^[「〔]|[」〕]$/g, "")) || re.test(text));
    if (rule) add(`只在一邊｜${rule[1]}`, r, rule[1], "—");
    else if (/圖示/.test(r.kind)) add(`${r.kind}｜圖示在兩邊掛的元素不同或那一列沒配到`, r, "跟著所在那一列的文字走（那一列配不到，圖示也配不到）", "—");
    else if (/控制項/.test(r.kind)) add(`${r.kind}｜清單列本身是按鈕（成品）或整列是連結（定案）`, r, "兩邊把哪一層做成可按的元素不同；名稱因此對不上", "—");
    else if (TEXTY.test(text)) add(`只在一邊｜內文句子（摘要、內文段落的切法或截斷不同）`, r, "定案列第一句、成品列全文或加句號", "—");
    else { unattributed += 1; add(`未歸因｜${r.kind}｜${text.slice(0, 30)}`, r, "未歸因", "—"); }
    continue;
  }
  const t = r.py ?? r.ax;
  const type = `${t.tag}${t.owner ? "." + t.owner : ""}`;
  const delta = r.kind === "位移" ? `差 ${String(r.p).match(/再差 ([+-][\d.]+)/)?.[1]}` : ["x", "控制項 x", "控制項 y"].includes(r.kind) ? `差 ${Math.round((Number(r.p) - Number(r.a)) * 2) / 2}` : `${r.a} → ${r.p}`;
  add(`${r.kind}｜${type}｜${delta}`, r, "樣式值不同", where(t.owner));
}
const list = [...groups.values()].sort((a, b) => b.n - a.n);
let md = `共 ${rows.length} 條，收成 ${list.length} 群；未歸因 ${unattributed} 條\n\n| 條數 | 畫面 | 群（屬性｜元素種類｜差值） | 樣式位置 | 例 |\n| --- | --- | --- | --- | --- |\n`;
for (const g of list) md += `| ${g.n} | ${[...g.screens].join(" ")} | ${g.key.replace(/\|/g, "\\|")} | ${g.where} | ${g.samples[0].replace(/\|/g, "\\|")} |\n`;
if (out) writeFileSync(out, md);
console.log(md.split("\n")[0]);
// 依樣式位置再合一次：同一個檔案的同一條規則改一次
const byWhere = new Map();
for (const g of list) { const k = g.where; byWhere.set(k, (byWhere.get(k) ?? 0) + g.n); }
console.log([...byWhere.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}\t${k}`).join("\n"));
