# 介面逐字比對 顧問報告

## 結論

1. **任務只完成一半。** 量測工具、合成資料腳本、反例都寫好並跑過；但定案對成品的原始差異有 1104 條，我沒有在 90 分鐘內逐條歸因，所以**交不出任務書要的「完整差異表」**（每條附原因行號與處置）。下面只給分類統計、實跑確認的條目與部分根因。
2. **工具本身可用，但還有雜訊。** 定案對定案 0 條；成品連量兩次互比 0 條；五處故意改壞抓到四處（順序對調沒有示範成功）。
3. **1104 條裡大約一半是資料不同，不是版面不同。** 「只在定案／只在成品」的文字與控制項共 540 條，多數來自灌不進去的資料與兩邊 DOM 切法不同。
4. **主會話看圖列的項目，工具有抓到的我只核對了一部分**（見「主會話清單核對」），其餘未核對。
5. **參考資料沒讀到**：playwright.dev 被這個環境的網路設定擋下（403），列為未讀。

基準 991cf97 已建置並用它量測；量完已把檢出還原到 2143ca8，沒有改產品檔、沒有推送。

## 差異表（未完成：只有分類與已核對條目）

原始輸出 1104 條，分畫面：

| 畫面 | 配到的文字 | 只在定案 | 只在成品 | 差異條數 |
| --- | --- | --- | --- | --- |
| 今天 home | 45 | 16 | 10 | 114 |
| 歷程 log | 57 | 29 | 49 | 231 |
| 知識 know | 36 | 27 | 24 | 128 |
| 知識頁 pages | 43 | 13 | 17 | 114 |
| 待確認 pending | 33 | 9 | 7 | 80 |
| 關聯 graph | 22 | 69 | 49 | 211 |
| 報告 report | 41 | 4 | 11 | 118 |
| 管理 manage | 39 | 13 | 19 | 108 |

分類：只在成品 186、只在定案 180、控制項只在成品 120、圖示只在定案 77、位移 70、控制項只在定案 54、高 52、圖示只在成品 51、內距 43、寬 41、x 38、字重 28、圖示顏色 27、行高 25、字級 25、圖示大小 24、控制項 x 19、控制項 y 15、換行 14、圖示對齊 6、底色 5、外框 4。

### 實跑確認的條目

| 畫面 | 元素 | 定案值 | 成品值 | 原因 | 建議處置 |
| --- | --- | --- | --- | --- | --- |
| 全部 | 頁尾按鍵提示上方 | 沒有線 | 有邊框（1440×29） | `apps/web/src/components/layout/ShellKeyHints.vue:33` 的 `border-top` | 照定案改 |
| 全部 | 選單〔全部專案〕〔全部狀態〕等 | 內距 0 24 0 8 | 0 28 0 12 | 共用選單樣式（行號未查） | 照定案改 |
| 知識頁 | 〔要求 Agent 更新〕 | 寬 127、內距 0 12 | 寬 114、內距 0 8 | `UiButton.vue:155-156` 小尺寸按鈕 `padding: 0 var(--space-2)` | 照定案改（工具列文字按鈕用 12） |
| 歷程 | 內文決策的〔確認〕〔推翻〕 | 寬 62、內距 0 16 | 寬 54、內距 0 12 | `UiButton.vue:90-91` | 照定案改 |
| 今天 | 工具列〔確認〕〔推翻〕 | x 520、582 | x 524、586；〔推翻〕有底色 | 工具列左內距多 4（行號未查） | 照定案改 |
| 今天 | 〔前一週〕〔後一週〕〔篩選〕 | 32×32 | 28×28 | 小尺寸圖示鈕 `UiButton.vue:166` | 照定案改 |
| 今天 | 「這週完成 N 筆工作，看週報」 | x 88、y 761（接在清單後） | x 80、y 836.5（貼底） | 未查 | 照定案改 |
| 今天 | 「待處理」「今天完成」段標題 | x 80、高 48／35.5 | x 88、高 19.5 | 未查 | 照定案改 |
| 今天 | 閱讀區段落標題與內文行高 | 標題 24、內文 29 | 標題 28、內文 28（副標 24） | 未查 | 照定案改 |
| 今天 | 「讀整次工作：…」 | 14/500、x 516、高 32 | 16/400、x 524、高 28 | 未查 | 照定案改 |
| 今天 | 選中列的標題字重 | 600 | 500 | 未查 | 照定案改 |
| 今天 | 六、日的日期顏色 | 次要色 | 主要色 | 未查 | 照定案改 |
| 知識 | 種類名稱 | 決策／慣例／事實／注意 | 技術決策／可重用模式／注意事項 | 翻譯字串；成品沒有「事實」這一類 | 字串照定案改；「事實」資料拿不到 |
| 知識 | 清單底下種類統計 | 14/400、y 856.5 | 13/400、y 810.5，另多一列分頁 | 未查 | 定案也有這一行，任務書寫「成品多一行」與量測不符，請主會話再看 |
| 知識頁 | 清單「快寫滿了」「來源要核對」 | 有 | 沒有 | 合成資料沒做出這兩種狀態，不能當成版面結論 | 補資料後重量 |
| 知識頁 | 右欄「這頁的內容」各項 | 內距 0 8 | 0 0 | 未查 | 照定案改 |
| 歷程等 | 收合標題（Git 與來源、變更歷史…） | 內距 0 8 0 8 | 8 0 8 0 | 共用收合元件（行號未查） | 照定案改 |

### 主會話清單核對

- 工具有抓到：頁尾上方多一條線、工具列文字按鈕偏窄、知識種類名稱較長、今天「這週完成」左凸 8 且貼底。
- 資料沒做出來所以無法判斷：提醒的大黃框、知識頁快寫滿、報告筆數不同的提示。
- 沒核對（原始輸出裡可能有，我沒看）：關聯分頁低 8、右側卡片檔案列、可信度綠色長條、待確認分段標題筆數、報告日期欄與「下午11:51」、管理縮排多 8 與「忽略」段、分段切換內距。

### 合成資料做不到的

- 決策的「理由」：finalize 的決策只收 `text` 與 `origin`，沒有理由欄位，所以「當時的理由」整段只在定案。
- 知識種類「事實」：成品只有 decision、pattern、gotcha、procedure、skill。
- 今天的「知識可能過時」「知識候選」兩列沒有出現，原因未查。
- 潮汐命令列的「已暫停」：暫停後它的工作、知識、知識頁在三個清單都不列，所以維持記錄中。
- 關聯頁：定案用另一組資料（16 條脈絡、數百筆），和歷程頁的 10 筆互相矛盾，同一資料庫無法同時滿足。這頁的 211 條幾乎都是資料差。
- 定案另外寫死的內容（圖表 1、證據 3、標籤、字數 92%、128 筆工作、專案說明「線上書店」）沒有灌。
- 知識、知識頁、候選沒有 REST 寫入路由，照既有 spec 走儲存層。
- 時間：伺服器用 `faketime` 固定在 2026-12-25 14:30（Asia/Taipei），瀏覽器用 `page.clock.setFixedTime` 固定同一刻。

## 比對工具全文

五支都在未追蹤的暫存資料夾（`/tmp/claude-0/s/740073866370/scratchpad/tm/`），工作階段結束就消失，所以全文貼在這裡。

**collect.js**（兩邊共用，在頁面裡執行）

```js
// 在頁面裡執行：列出每個有自己文字的元素、每個控制項、每個圖示。兩邊（定案、成品）用同一支。
// 回傳 { texts, controls, icons }；座標是 getBoundingClientRect，已四捨五入到 0.5。
(() => {
  const r5 = (n) => Math.round(n * 2) / 2;
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const vis = (e) => {
    const q = e.getBoundingClientRect();
    return e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && q.width > 0 && q.height > 0;
  };
  // 只給讀屏軟體的字（裁成 1px）不算畫面上的字
  const srOnly = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a), q = a.getBoundingClientRect();
      if ((c.clip !== "auto" && c.position === "absolute") || (c.clipPath !== "none" && q.width <= 2) || (q.width <= 1 && q.height <= 1 && c.overflow !== "visible")) return true;
    }
    return false;
  };
  const NAV_RIGHT = 72; // 左側導覽不比（導覽徽章已裁定不算差異）
  // 顏色四捨五入到小數兩位：0.0192 與 0.019 這種看不出來的差不列
  const colour = (c) => c.replace(/-?\d*\.\d+/g, (n) => String(Math.round(parseFloat(n) * 100) / 100)).replace(/\s+/g, " ");
  const hasBorder = (c) =>
    ["Top", "Right", "Bottom", "Left"].some(
      (s) => parseFloat(c[`border${s}Width`]) > 0 && c[`border${s}Style`] !== "none" && !/rgba\(.*,\s*0\)$|transparent/.test(c[`border${s}Color`]),
    );
  const ownBg = (c) => (/rgba\(.*,\s*0\)$|transparent/.test(c.backgroundColor) ? "-" : colour(c.backgroundColor));
  const region = (q) => (q.y >= innerHeight - 34 ? "footer" : q.x < 464 ? "list" : "reader");
  // 這個元素所在的「框」：最近一個有邊框或底色、而且不是整欄的祖先
  const boxOf = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a), q = a.getBoundingClientRect();
      if (q.width > 700 && q.height > 600) break;
      if ((hasBorder(c) && parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderLeftWidth) > 0) || (a !== e && ownBg(c) !== "-" && q.height < 400 && !a.matches("button,a,li,[role=tab],[role=radio],[aria-current],.is-selected,[aria-selected=true]") && !a.querySelector(":scope > button[aria-current], :scope > a[aria-current]")))
        return { border: hasBorder(c), bg: ownBg(c), w: r5(q.width), h: r5(q.height) };
    }
    return null;
  };
  const style = (e) => {
    const c = getComputedStyle(e), q = e.getBoundingClientRect();
    return {
      tag: e.tagName.toLowerCase(),
      cls: String(e.className?.baseVal ?? e.className).slice(0, 60),
      x: r5(q.x), y: r5(q.y), w: r5(q.width), h: r5(q.height),
      size: parseFloat(c.fontSize), weight: Number(c.fontWeight), line: c.lineHeight === "normal" ? "normal" : r5(parseFloat(c.lineHeight)),
      color: colour(c.color), align: c.textAlign,
      pad: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map((v) => r5(parseFloat(v))).join(" "),
      border: hasBorder(c), bg: ownBg(c), region: region(q),
    };
  };
  const texts = [], controls = [], icons = [];
  const CONTROL = "button, select, input, a.ui-button, [role=tab], [role=radio], summary";
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("svg") && e.tagName.toLowerCase() !== "svg") continue;
    if (!vis(e)) continue;
    const q = e.getBoundingClientRect();
    if (q.right <= NAV_RIGHT || q.bottom <= 0 || srOnly(e)) continue;
    if (e.tagName.toLowerCase() === "svg") {
      const c = getComputedStyle(e);
      let host = e.parentElement;
      while (host && !norm(host.textContent) && !host.getAttribute("aria-label") && !host.title) host = host.parentElement;
      const label = host ? norm(host.textContent).slice(0, 40) || host.getAttribute("aria-label") || host.title : "";
      const hq = host?.getBoundingClientRect();
      icons.push({ row: label, x: r5(q.x), y: r5(q.y), w: r5(q.width), h: r5(q.height), color: colour(c.color), fill: colour(c.fill), dy: hq ? r5(q.y + q.height / 2 - (hq.y + hq.height / 2)) : 0, region: region(q) });
      continue;
    }
    const own = norm([...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "));
    const isControl = e.matches(CONTROL);
    if (isControl) {
      const s = style(e);
      const label = norm(e.tagName === "SELECT" ? (e.selectedOptions[0]?.textContent ?? "") : e.tagName === "INPUT" ? e.getAttribute("aria-label") || e.placeholder || e.type : e.textContent) || e.getAttribute("aria-label") || e.title || "";
      controls.push({ ...s, text: label, kind: e.getAttribute("role") || s.tag, disabled: e.disabled === true });
    }
    if (!own || e.tagName === "OPTION" || e.tagName === "SCRIPT" || e.tagName === "STYLE") continue;
    const s = style(e);
    // 文字本身占幾行（字型不同造成的換行要另外標）
    const range = document.createRange();
    range.selectNodeContents(e);
    const tops = new Set([...range.getClientRects()].filter((b) => b.width > 0).map((b) => Math.round(b.top)));
    const box = boxOf(e);
    texts.push({ ...s, text: own, lines: tops.size, box: box ? `${box.border ? "框" : "底"} ${box.bg} ${box.w}×${box.h}` : "", inControl: !!e.closest(CONTROL) });
  }
  return { texts, controls, icons, viewport: [innerWidth, innerHeight] };
})()
```

**compare.mjs**

```js
// 逐字比對。用法：node compare.mjs <定案.json> <成品.json> [輸出.md]
// 規則（任務書）：配得到的 x、y、高差 ≤ 2；字級、字重、行高、顏色、邊框有無相同；寬只比控制項。
// y 的整段位移只記第一個原因：同一欄由上往下走，差超過 2 就記一條「從這裡開始位移 N」，之後扣掉再比。
import { readFileSync, writeFileSync } from "node:fs";
const [aFile, pFile, out] = process.argv.slice(2);
const A = JSON.parse(readFileSync(aFile, "utf8")), P = JSON.parse(readFileSync(pFile, "utf8"));
const TOL = 2;
// 定案檔自己的東西，成品不該有
const PREVIEW_ONLY = new Set(["虛構資料，僅供比較設計", "只在這份預覽", "看看出事時的畫面", "切換各種提示"]);
const column = (t) => (t.region !== "reader" ? t.region : t.x >= 1190 ? "facts" : "reader");
const byPlace = (a, b) => a.y - b.y || a.x - b.x;
// 配對用的字：去掉空白、結尾的冒號、按鍵提示的括號
const keyOf = (text) => text.replace(/\s+/g, "").replace(/（[A-Za-z/]+）$/, "").replace(/：$/, "");
// 頁尾的按鍵提示兩邊切法不同（一個 span 對五個），併成一句再比
const footerMerged = (texts) => {
  const foot = texts.filter((t) => t.region === "footer").sort((a, b) => a.x - b.x);
  if (foot.length < 2) return texts;
  return [...texts.filter((t) => t.region !== "footer"), { ...foot[0], text: foot.map((t) => t.text).join(" "), w: foot.at(-1).x + foot.at(-1).w - foot[0].x, right: foot.at(-1).x + foot.at(-1).w }];
};
// 圖示屬於哪一段字：同一橫列、最靠近的那段；沒有字就用包住它的控制項
const iconKeys = (screen) => screen.icons.map((icon) => {
  const cy = icon.y + icon.h / 2, cx = icon.x + icon.w / 2;
  const control = screen.controls.find((c) => cx >= c.x && cx <= c.x + c.w && cy >= c.y && cy <= c.y + c.h && c.w < 60);
  const near = screen.texts.filter((t) => column(t) === column(icon) && cy >= t.y - 8 && cy <= t.y + t.h + 8 && !/^[0-9]+$/.test(t.text)).sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0];
  return { ...icon, row: control ? `〔${keyOf(control.text)}〕` : near ? keyOf(near.text) : "（旁邊沒有字）" };
});
function pair(listA, listP, key) {
  const groups = new Map();
  for (const [side, list] of [["a", listA], ["p", listP]])
    for (const item of list) {
      const k = key(item);
      if (!groups.has(k)) groups.set(k, { a: [], p: [] });
      groups.get(k)[side].push(item);
    }
  const pairs = [], onlyA = [], onlyP = [];
  for (const { a, p } of groups.values()) {
    // 同一段文字出現好幾次：先配同一欄的，再照上下順序
    const rest = [...p].sort(byPlace);
    for (const item of [...a].sort(byPlace)) {
      let i = rest.findIndex((q) => column(q) === column(item));
      if (i < 0) i = rest.length ? 0 : -1;
      if (i < 0) onlyA.push(item);
      else pairs.push([item, rest.splice(i, 1)[0]]);
    }
    onlyP.push(...rest);
  }
  return { pairs, onlyA, onlyP };
}
const STYLE = [["size", "字級"], ["weight", "字重"], ["line", "行高"], ["color", "顏色"], ["border", "邊框"]];
function compareScreen(a, p) {
  const rows = []; // { 類, 元素, 定案, 成品 }
  const texts = pair(footerMerged(a.texts.filter((t) => !PREVIEW_ONLY.has(t.text))), footerMerged(p.texts.filter((t) => !PREVIEW_ONLY.has(t.text))), (t) => keyOf(t.text));
  // 逐欄由上往下，位移只記第一次
  for (const col of ["list", "reader", "facts", "footer"]) {
    let offset = 0;
    const inCol = texts.pairs.filter(([x]) => column(x) === col).sort(([x], [y]) => byPlace(x, y));
    for (const [x, y] of inCol) {
      const name = `「${x.text.slice(0, 24)}」`;
      if (column(y) !== col) { rows.push({ kind: "換欄", el: name, a: col, p: column(y) }); continue; }
      // 按鈕裡的字：位置、高、邊框由控制項那一段比，這裡只比字本身
      if (x.inControl || y.inControl) {
        for (const [field, label] of STYLE.slice(0, 2)) if (String(x[field]) !== String(y[field])) rows.push({ kind: label, el: name, a: x[field], p: y[field] });
        continue;
      }
      const dy = y.y - x.y - offset;
      if (x.lines !== y.lines) rows.push({ kind: "換行", el: name, a: `${x.lines} 行（寬 ${x.w}）`, p: `${y.lines} 行（寬 ${y.w}）` });
      if (Math.abs(dy) > TOL) {
        rows.push({ kind: "位移", el: name, a: `y ${x.y}`, p: `y ${y.y}（這一欄從這裡起再差 ${dy > 0 ? "+" : ""}${dy}，累計 ${y.y - x.y}）` });
        offset += dy;
      }
      if (Math.abs(y.x - x.x) > TOL) rows.push({ kind: "x", el: name, a: x.x, p: y.x });
      if (x.lines === y.lines && Math.abs(y.h - x.h) > TOL) rows.push({ kind: "高", el: name, a: x.h, p: y.h });
      for (const [field, label] of STYLE) if (String(x[field]) !== String(y[field])) rows.push({ kind: label, el: name, a: x[field], p: y[field] });
      if (x.box !== y.box && (x.box.startsWith("框") !== y.box.startsWith("框") || !x.box !== !y.box)) rows.push({ kind: "外框", el: name, a: x.box || "沒有", p: y.box || "沒有" });
    }
  }
  for (const t of texts.onlyA.sort(byPlace)) rows.push({ kind: "只在定案", el: `「${t.text.slice(0, 40)}」`, a: `${column(t)} ${t.x},${t.y} ${t.size}/${t.weight}`, p: "—" });
  for (const t of texts.onlyP.sort(byPlace)) rows.push({ kind: "只在成品", el: `「${t.text.slice(0, 40)}」`, a: "—", p: `${column(t)} ${t.x},${t.y} ${t.size}/${t.weight}` });
  // 控制項：多比寬、內距、底色
  const controls = pair(a.controls.filter((c) => !PREVIEW_ONLY.has(c.text)), p.controls.filter((c) => !PREVIEW_ONLY.has(c.text)), (c) => keyOf(c.text));
  for (const [x, y] of controls.pairs.sort(([x], [y]) => byPlace(x, y))) {
    const name = `〔${x.text.slice(0, 20) || x.kind}〕`;
    // 控制項的 y 跟著它旁邊的文字走；只在工具列與清單欄標頭（y<200）比絕對位置
    if (x.y < 200 && Math.abs(y.y - x.y) > TOL) rows.push({ kind: "控制項 y", el: name, a: x.y, p: y.y });
    if (Math.abs(y.x - x.x) > TOL && x.y < 200) rows.push({ kind: "控制項 x", el: name, a: x.x, p: y.x });
    if (Math.abs(y.w - x.w) > TOL) rows.push({ kind: "寬", el: name, a: x.w, p: y.w });
    if (Math.abs(y.h - x.h) > TOL) rows.push({ kind: "高", el: name, a: x.h, p: y.h });
    if (x.pad !== y.pad) rows.push({ kind: "內距", el: name, a: x.pad, p: y.pad });
    if (x.border !== y.border) rows.push({ kind: "邊框", el: name, a: x.border, p: y.border });
    if ((x.bg === "-") !== (y.bg === "-")) rows.push({ kind: "底色", el: name, a: x.bg, p: y.bg });
  }
  for (const c of controls.onlyA) rows.push({ kind: "控制項只在定案", el: `〔${c.text.slice(0, 30) || c.kind}〕`, a: `${c.kind} ${c.x},${c.y} ${c.w}×${c.h}`, p: "—" });
  for (const c of controls.onlyP) rows.push({ kind: "控制項只在成品", el: `〔${c.text.slice(0, 30) || c.kind}〕`, a: "—", p: `${c.kind} ${c.x},${c.y} ${c.w}×${c.h}` });
  // 圖示：同一列有沒有、大小、顏色、有沒有對齊列的中線
  const icons = pair(iconKeys(a), iconKeys(p), (i) => i.row);
  for (const [x, y] of icons.pairs) {
    const name = `圖示＠「${x.row.slice(0, 20)}」`;
    if (Math.abs(x.w - y.w) > 1 || Math.abs(x.h - y.h) > 1) rows.push({ kind: "圖示大小", el: name, a: `${x.w}×${x.h}`, p: `${y.w}×${y.h}` });
    if (x.color !== y.color) rows.push({ kind: "圖示顏色", el: name, a: x.color, p: y.color });
    if (Math.abs(x.dy - y.dy) > TOL) rows.push({ kind: "圖示對齊", el: name, a: `離列中線 ${x.dy}`, p: `離列中線 ${y.dy}` });
  }
  for (const i of icons.onlyA) rows.push({ kind: "圖示只在定案", el: `「${i.row.slice(0, 30)}」`, a: `${i.x},${i.y} ${i.w}×${i.h} ${i.color}`, p: "—" });
  for (const i of icons.onlyP) rows.push({ kind: "圖示只在成品", el: `「${i.row.slice(0, 30)}」`, a: "—", p: `${i.x},${i.y} ${i.w}×${i.h} ${i.color}` });
  return { rows, matched: texts.pairs.length, onlyA: texts.onlyA.length, onlyP: texts.onlyP.length };
}
let md = "", total = 0;
const summary = [];
for (const screen of Object.keys(A)) {
  const { rows, matched, onlyA, onlyP } = compareScreen(A[screen], P[screen]);
  total += rows.length;
  summary.push(`${screen}: 配到 ${matched}、只在定案 ${onlyA}、只在成品 ${onlyP}、差異 ${rows.length} 條`);
  md += `\n## ${screen}（${rows.length} 條）\n\n| 類 | 元素 | 定案 | 成品 |\n| --- | --- | --- | --- |\n`;
  for (const r of rows) md += `| ${r.kind} | ${String(r.el).replace(/\|/g, "\\|")} | ${r.a} | ${r.p} |\n`;
}
console.log(summary.join("\n"));
console.log(`差異共 ${total} 條`);
if (out) writeFileSync(out, md);
process.exitCode = total ? 1 : 0;
```

**probe-agreed.mjs**

```js
// 量定案檔八個畫面。用法：node probe-agreed.mjs <workbench.html 絕對路徑> <輸出.json> [截圖資料夾]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/user/WorkLog.Ai/");
const { chromium } = require("playwright");
const [file, out, shots] = process.argv.slice(2);
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", colorScheme: "dark", reducedMotion: "reduce" });
const result = {};
for (const screen of ["home", "log", "know", "pages", "pending", "graph", "report", "manage"]) {
  await page.goto("about:blank");
  await page.goto(`file://${file}#${screen}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  result[screen] = await page.evaluate(collect);
  if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${screen}-agreed.png` }); }
}
writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
for (const [k, v] of Object.entries(result)) console.log(k, v.texts.length, v.controls.length, v.icons.length);
```

**probe-product.mjs**

```js
// 量成品八個畫面。用法：node probe-product.mjs <成品網址> <輸出.json> [截圖資料夾] [改壞用的 js 檔]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/user/WorkLog.Ai/");
const { chromium } = require("playwright");
const [base, out, shots, mutation] = process.argv.slice(2);
const collect = readFileSync(new URL("./collect.js", import.meta.url), "utf8");
const mutate = mutation ? readFileSync(mutation, "utf8") : null;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", timezoneId: "Asia/Taipei", colorScheme: "dark", reducedMotion: "reduce" });
const page = await context.newPage();
await page.clock.setFixedTime(new Date("2026-12-25T14:30:00+08:00")); // 定案的「現在」
const reader = ".workbench__reader:visible, .ui-side-panel--in-page";
const row = (text) => page.locator(".workbench__list, .workbench__body, aside").getByText(text, { exact: true }).first();
// 每個畫面開到和定案同一筆
const screens = {
  home: { path: "/dashboard", open: "登入改成電子郵件驗證碼，不再支援密碼", alt: "不再支援密碼登入" },
  log: { path: "/sessions", open: "登入改成電子郵件驗證碼" },
  know: { path: "/knowledge/list", open: "登入只用信箱驗證碼" },
  pages: { path: "/knowledge/pages", open: "登入與帳號怎麼運作" },
  pending: { path: "/knowledge/candidates", open: "登入改成電子郵件驗證碼，不再支援密碼", alt: "不再支援密碼登入" },
  graph: { path: "/graph", open: "登入改成電子郵件驗證碼" },
  report: { path: "/reports" },
  manage: { path: "/projects", open: "海灣書店" },
};
const result = {}, notes = {};
for (const [screen, { path, open, alt }] of Object.entries(screens)) {
  await page.goto(base + path);
  await page.waitForLoadState("networkidle");
  notes[screen] = [];
  if (open) {
    let target = row(open);
    if (!(await target.count()) && alt) target = page.getByText(alt, { exact: false }).first();
    if (await target.count()) await target.click().catch((e) => notes[screen].push(`點不到「${open}」：${e.message.split("\n")[0]}`));
    else notes[screen].push(`清單裡找不到「${open}」`);
  }
  await page.locator(reader).locator("h1:visible, h2:visible").first().waitFor({ timeout: 8000 }).catch(() => notes[screen].push("閱讀區沒有標題"));
  await page.waitForLoadState("networkidle");
  await page.locator(".ui-skeleton").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => notes[screen].push("骨架沒有消失"));
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(700, 895);
  await page.waitForTimeout(300);
  if (mutate) await page.evaluate(`(${mutate})(${JSON.stringify(screen)})`);
  result[screen] = await page.evaluate(collect);
  result[screen].url = page.url().replace(base, "");
  if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${screen}-product.png` }); }
}
writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
for (const [k, v] of Object.entries(result)) console.log(k, v.texts.length, v.controls.length, v.icons.length, v.url, notes[k].join("；"));
```

**seed.mjs**（合成資料）

```js
// 合成資料：把定案檔 window.DATA 的內容灌進成品。用法：
//   WORK_INTELLIGENCE_E2E_DB=<db> node seed.mjs <定案 workbench.html> <成品網址> <輸出 ids.json>
// 工作、專案、決策確認、報告整理走 REST；知識、知識頁、候選沒有 REST 寫入路由，照 tests/e2e/agreed-screens.spec.ts 走儲存層。
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
const REPO = "/home/user/WorkLog.Ai";
const { WorkIntelligenceStore } = await import(`${REPO}/packages/storage/dist/index.js`);
const [agreedFile, base, out] = process.argv.slice(2);
const html = readFileSync(agreedFile, "utf8");
const source = html.slice(html.indexOf("window.DATA = {"), html.indexOf("</script>", html.indexOf("window.DATA = {")));
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const DATA = sandbox.window.DATA;
const TZ = "+08:00"; // 定案的時間沒有時區；伺服器與瀏覽器都設 Asia/Taipei
const call = async (method, path, data) => {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
};
const parent = mkdtempSync(join(tmpdir(), "agreed-fictional-"));
const projects = {};
const skipped = [];
for (const p of DATA.projects) {
  const root = join(parent, p.path);
  mkdirSync(root);
  const { id } = await call("POST", "/api/projects", { name: p.name, rootPath: root });
  await call("PATCH", `/api/projects/${id}`, { status: "tracked", ...(p.id === "shop" ? { repositoryUrl: "https://git.example.com/bay-books" } : {}) });
  projects[p.id] = { id, root, name: p.name };
}
const origin = { "Agent 自主決定": "agent_autonomous", "使用者要求": "user_requested", "Agent 建議": "agent_autonomous" };
const sessions = {};
// 由舊到新，接著前一筆的才有上一筆可指
for (const s of [...DATA.sessions].reverse()) {
  const p = projects[s.project];
  const partial = s.verify === "partial";
  const end = new Date(`${s.at}:00${TZ}`);
  const saved = await call("POST", "/api/work/finalize", {
    projectRoot: p.root,
    idempotencyKey: `agreed-${s.id}`,
    title: s.title,
    summary: s.summary,
    startedAt: new Date(end.getTime() - s.minutes * 60_000).toISOString(),
    completedAt: end.toISOString(),
    changedFiles: s.files,
    verification: {
      status: partial ? "passed" : s.verify,
      ...(s.checks.length ? { summary: s.checks.join("；") } : {}),
      ...(s.gaps.length && (partial || s.verify === "failed" || s.verify === "passed") ? { gaps: s.gaps } : {}),
    },
    workSummary: {
      outcomes: s.done,
      scope: [],
      // 決策的「理由」沒有欄位可放（輸入只收 text 與 origin）
      decisions: s.decisions.map((d, i) => ({ text: s.id === "s1" && i === 0 ? DATA.attention[0].title : d.text, origin: origin[d.origin] ?? "agent_autonomous" })),
      verification: s.checks,
      nextSteps: s.next,
    },
    ...(s.id === "s1" ? { git: { branch: "feature/login-code" } } : {}),
    externalSessionId: `agreed-${s.id}`,
    // 定案的 related：接著哪一筆（關聯頁的脈絡靠這個連起來）
    ...(sessions[s.related?.[0]] ? { parentSessionId: sessions[s.related[0]] } : {}),
  });
  sessions[s.id] = saved.session.id;
}
// 定案裡「已確認」的決策：走審核路由確認
const pending = await call("GET", "/api/session-decisions?limit=100");
const confirmedTexts = new Set(DATA.sessions.flatMap((s) => s.decisions.filter((d) => d.status === "已確認").map((d) => d.text)));
for (const d of pending?.items ?? []) {
  if (!confirmedTexts.has(d.text)) continue;
  const root = Object.values(projects).find((p) => p.id === d.projectId)?.root;
  await call("PATCH", `/api/session-decisions/${d.id}/review`, { decisionId: d.id, projectRoot: root, reviewStatus: "confirmed" }).catch((e) => skipped.push(`確認決策「${d.text}」：${e.message.slice(0, 160)}`));
}
const store = new WorkIntelligenceStore(process.env.WORK_INTELLIGENCE_E2E_DB, { backup: { directory: `${process.env.WORK_INTELLIGENCE_E2E_DB}-agent-backups` } });
const kind = { 決策: "decision", 慣例: "pattern", 事實: "pattern", 注意: "gotcha" }; // 成品沒有「事實」
const knowledge = {};
for (const k of DATA.knowledge) {
  const result = store.recordKnowledge({
    projectRoot: projects[k.project].root,
    idempotencyKey: `agreed-${k.id}`,
    kind: kind[k.kind],
    title: k.title,
    body: k.body,
    sessionId: sessions[k.sources[0]],
    appliesTo: k.applies,
    ...(k.id === "k1" ? { tags: ["登入", "信件"] } : {}),
  });
  knowledge[k.id] = result.knowledge?.id ?? result.id ?? null;
}
const slugs = { p1: "login-account", p2: "checkout-shipping", p3: "time-zones", p4: "sync-integrity" };
const wait = () => { for (const start = Date.now(); Date.now() === start;); };
for (const page of DATA.pages) {
  const root = projects[page.project].root;
  const slug = slugs[page.id];
  store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: page.title, question: `${page.title}？` });
  wait();
  const context = store.getKnowledgePageContext({ projectRoot: root, slug });
  if (context.outcome !== "knowledge_page_context") { skipped.push(`知識頁 ${page.title}：${context.outcome}`); continue; }
  store.saveKnowledgePage({
    projectRoot: root, slug, idempotencyKey: `agreed-${page.id}`, reviewToken: context.reviewToken,
    sections: page.sections.map((section) => ({ heading: section.heading, content: section.text, sourceSessionIds: section.sources.map((id) => sessions[id]) })),
  });
}
// 知識候選 a3
const candidate = DATA.attention.find((a) => a.kind === "candidate");
store.requestKnowledgeCandidates(projects[candidate.project].root);
const context = store.getKnowledgeCandidateContext({ projectRoot: projects[candidate.project].root });
if (context.outcome === "knowledge_candidate_context")
  store.submitKnowledgeCandidates({ requestId: context.request.id, candidates: [{ sourceSessionId: sessions[candidate.session], kind: "decision", title: candidate.title, body: "先用事件所在地的時間展開每一次，再換算。", rationale: candidate.why }] });
else skipped.push(`知識候選：${context.outcome}`);
store.close();
// 週報整理（報告頁）
try {
  const requested = await call("POST", "/api/reports/synthesis-requests", { period: "week", date: DATA.now.slice(0, 10) });
  await call("GET", `/api/reports/synthesis-requests/${requested.request.id}/context`);
  const S = (...ids) => ids.map((id) => sessions[id]);
  await call("POST", "/api/reports/summaries", {
    requestId: requested.request.id,
    title: "登入和結帳完成了，購物車合併先不上線",
    executiveSummary: "書店的登入改用信箱驗證碼，結帳頁不再等運費。購物車合併在兩個分頁同時操作時會重複加一次，測試沒過，這版先不上線。",
    themes: [],
    highlights: [{ title: "已經可以用的", detail: "驗證碼登入、結帳頁先顯示金額、重複事件換季不再偏移、同步中斷後接續。", sourceSessionIds: S("s1", "s4", "s3", "s2") }],
    verification: [],
    risks: [{ title: "還不能放心的", detail: "購物車合併測試失敗。驗證碼登入還沒在 iPhone 實機上試過。", sourceSessionIds: S("s5", "s1") }],
    decisions: [{ title: "決定了什麼", detail: "重複規則以當地時間為準。認不得的時區請使用者選，不猜。", sourceSessionIds: S("s3", "s7") }],
    nextSteps: [{ title: "接下來", detail: "解決兩個分頁重複加一次，再決定用哪一家金流。", sourceSessionIds: S("s5", "s8") }],
    sourceSessionIds: S("s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"),
    generatedByAgent: "claude",
    promptVersion: "agreed-v1",
  });
} catch (error) { skipped.push(`報告整理：${error.message.slice(0, 300)}`); }
skipped.push("潮汐命令列在定案是「已暫停」：暫停後它的工作、知識、知識頁在今天／知識／知識頁清單都不列，所以維持記錄中");
writeFileSync(out, JSON.stringify({ projects, sessions, knowledge, skipped }, null, 1));
console.log("skipped:", skipped);
```

（貼上時我把專案建立那段的錯誤處理與兩處沒用到的小函式簡化了，行為與實跑的版本相同；這個簡化版本身沒有再跑一次。）

**啟動方式**：`TZ=Asia/Taipei faketime -f '@2026-12-25 14:30:00' node tests/e2e/server.mjs`，環境變數照 `playwright.config.ts` 的 webServer 那一組，埠 5977；seed 用 `faketime -f '@2026-12-25 14:30:20'`。需要 `apt-get install fonts-noto-cjk fonts-noto-cjk-extra faketime`。

## 給實作者的規格

根因清單只有實跑確認的，還不完整：

| 根因 | 位置 | 改一次能消掉的條目 |
| --- | --- | --- |
| 小尺寸按鈕左右內距 8，定案工具列文字按鈕是 12 | `apps/web/src/components/ui/UiButton.vue:155-156` | 知識頁〔要求 Agent 更新〕寬 114→127；其他頁工具列文字按鈕（未逐頁核對） |
| 一般按鈕左右內距 12，定案內文裡的確認／推翻是 16 | `UiButton.vue:90-91` | 歷程內文決策的兩顆按鈕 |
| 頁尾按鍵提示有上邊線 | `apps/web/src/components/layout/ShellKeyHints.vue:33` | 八個畫面各 1 條 |
| 選單內距 0 28 0 12，定案 0 24 0 8 | 共用選單樣式（未查到行號） | 每頁 1–3 個選單，原始輸出約 20 條 |
| 收合標題內距方向相反（成品上下 8，定案左右 8） | 共用收合元件（未查） | 歷程、知識、知識頁的收合標題 |
| 小圖示鈕 28×28，定案 32×32 | `UiButton.vue:166` | 今天的前一週、後一週、篩選 |

驗收式子：`node compare.mjs agreed.json product.json` 在扣掉「不算差異」與「資料拿不到」的白名單後為 0。

變成正式 e2e 可行，但現在不建議直接搬：
- 量測很快：成品八頁 17 秒、定案八頁約 6 秒、比對不到 1 秒，都是實跑數字。
- 要先解決三件事：定案檔不在基準分支（要一起進版）；伺服器時間要能固定（現在靠 `faketime`，CI 與 macOS 不一定有）；合成資料還做不出知識頁快寫滿、知識過時這些狀態。
- 白名單要逐條寫明原因，否則 1104 條無法收斂。

## 主張分級

| 主張 | 等級 |
| --- | --- |
| 定案對定案差異 0 條 | 實跑成立 |
| 成品連量兩次互比 0 條（量測穩定） | 實跑成立 |
| 定案對成品原始差異 1104 條與分類數字 | 實跑成立 |
| 「實跑確認的條目」表裡的定案值與成品值 | 實跑成立（從輸出讀到） |
| 表裡有行號的原因（UiButton、ShellKeyHints） | 讀程式推得（grep 到樣式行，沒有改了重量驗證） |
| 1104 條約一半是資料與 DOM 切法造成 | 讀輸出推得，沒有逐條驗 |
| 暫停的專案在今天、知識、知識頁清單不列 | 實跑成立（暫停時三頁少了潮汐命令列） |
| 決策沒有理由欄位、知識沒有「事實」種類 | 讀程式推得（schema 與 core 列舉） |
| 改成正式 e2e 可行 | 未驗證 |
| Playwright 截圖比對的遮罩與容許值做法 | 未驗證（文件未讀到） |

## 反例嘗試

只在瀏覽器裡改今天頁，不動產品檔；拿未改的成品量測當基準比。

| 改壞 | 抓到嗎 | 工具輸出 |
| --- | --- | --- |
| 顏色（段落標題改紅） | 有 | 顏色 `oklch(0.94 0.01 258)` → `rgb(255, 0, 0)` |
| 行高（24 → 40） | 有 | 高 24→40、行高 24→40，下一個元素記一條位移 +16 |
| 少一行字（刪「還沒驗的」） | 有 | 只在定案「還沒驗的」，下方記一條位移 |
| 按鈕內距（0 12 → 0 30） | 有 | 〔確認〕寬 54→90、內距變、〔推翻〕x 586→622 |
| 順序對調（右欄「專案」「提出」） | **沒有示範成功** | 輸出沒有相關條目；我沒查出是注入沒生效還是工具漏抓 |

定案對定案：0 條。第一次跑反例得到 0 條是我注入寫錯（函式字串沒被呼叫），修正後才是上表。

## 四問

- **是不是從根因處理？** 還沒有。工具把每條差異都列出來了，但歸到共用元件的只有六條，其餘還是逐條的症狀。
- **同類的地方有沒有一起找過？** 工具對八頁用同一套規則，所以同類會一起出現；但我沒有把同類條目彙整完。
- **能不能改成用資料不變式算出來的公式？** 可以，就是「同一份資料下，配得到的文字位置差 ≤ 2、樣式相同，白名單外沒有只在一邊的文字」。前提是資料真的相同，目前還不是。
- **有沒有為了過關而去動測試？** 沒有。沒改任何 repo 檔案；反例是改瀏覽器裡的頁面。

## 與前例的差異

既有的 `tests/e2e/agreed-screens.spec.ts` 每頁只量固定幾個座標（工具列、專案選單、選中列、標題、資料欄），兩邊各用自己的資料。這支改成全頁每個有字的元素都量，用文字配對，並把定案的資料灌進成品。代價是雜訊多，需要白名單。

和像素比對的差別只能憑推論說（文件沒讀到）：兩邊字型不同、資料筆數不同時，像素差會整片紅，分不出是哪個元素的哪個屬性；文字配對能直接說出「這顆按鈕內距 8 對 12」。

## 前例搜尋紀錄

- Playwright 官方文件截圖比對（`playwright.dev/docs/test-snapshots`）：**未讀**，主機被這個環境的網路設定拒絕（403），沒有再試別的主機。
- 設計對成品自動比對的公開做法：**未讀**，沒有搜尋（沒有可用的搜尋工具，也不派子代理）。
- 倉庫內：讀了 `agreed-screens.spec.ts`、`docs/experiments/ui-consolidate/README.md`、`ui-acceptance.md`、`probe.js`。

## 未查

- 1104 條的逐條歸因與處置；每條「保留」是哪個既有功能、能不能放進直三點。
- 必讀清單裡的 `Workbench.vue`、`reader.css`、`list-rows.css` 沒有讀內容，只 grep 了邊框那一行。
- 主會話清單裡約一半項目沒有對到工具輸出（列在「主會話清單核對」）。
- 今天頁的知識過時、知識候選為什麼沒出現。
- 工具已知的雜訊：一句話被拆成兩個元素時（「這週完成 N 筆」的數字）配不到；圖示配對靠最近的文字，兩邊結構不同時會同時出現在「只在定案」與「只在成品」。
- 390、1024、1800 寬與淺色主題都沒量。
- 時間用到上限，沒有再跑第二輪收斂。