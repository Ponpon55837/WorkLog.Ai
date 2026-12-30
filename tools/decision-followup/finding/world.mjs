// An invented shop whose user decided 24 things, among few or many open items that belong to none of them.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What the user decided. `left` is what a half-done one still owes; `later` closed what it owed; `unsaid` was never told. */
export const DECISIONS = [
  { state: "open", text: "網頁和 API 的筆數一律給實際數字", did: "網頁清單改成實際筆數", left: "API 的清單仍回 100+" },
  { state: "done", text: "訂單金額一律用整數分儲存", did: "訂單、退款、報表都改成整數分" },
  { state: "rule", text: "改提示文字前先查用語表", did: "照用語表改了三句提示" },
  { state: "unknown", text: "購物車最多放五十件", did: "購物車頁加上件數上限" },
  { state: "done", text: "登入失敗五次就鎖十分鐘", did: "登入頁加上鎖定", later: "後台登入也要鎖十分鐘" },
  { state: "open", text: "匯出檔的日期一律用 YYYY-MM-DD", did: "顧客匯出改好日期", left: "庫存匯出的日期還是舊格式" },
  { state: "unknown", text: "退款要寫原因才能送出", did: "退款視窗加上原因欄" },
  { state: "done", text: "商品圖一律壓到 200 KB 以下", did: "上傳時壓圖，舊圖也重壓過" },
  { state: "not_needed", text: "手機版也要有比價表", did: "桌面版加上比價表", dropped: "手機版比價表" },
  {
    state: "open",
    text: "折價券過期後保留三十天再刪",
    did: "過期的折價券不再刪除",
    left: "每天清掉過期滿三十天折價券的排程還沒寫",
  },
  { state: "done", text: "寄信失敗要重試三次", did: "訂單信會重試三次", later: "退款信也要重試三次" },
  { state: "unknown", text: "搜尋結果依上架時間排", did: "搜尋頁改成依上架時間排" },
  { state: "done", text: "缺貨商品不能加入購物車", did: "商品頁與購物車都擋下缺貨商品" },
  { state: "rule", text: "刪資料前一定先問使用者", did: "刪除測試資料前先問過" },
  { state: "open", text: "顧客電話在所有畫面都遮中間四碼", did: "訂單頁遮住電話", left: "出貨單列印仍印出完整電話" },
  { state: "unknown", text: "後台登入要兩步驟驗證", did: "後台登入頁加上驗證碼" },
  { state: "done", text: "運費未滿一千元才收", did: "結帳與訂單信的運費都改好" },
  { state: "not_needed", text: "舊版收據也要有統編", did: "新版收據加上統編", dropped: "舊版收據的統編" },
  { state: "done", text: "評論要買過才能寫", did: "評論表單只給買過的人", later: "評論 API 也要檢查買過沒有" },
  {
    state: "open",
    text: "所有清單的空白狀態都要有下一步按鈕",
    did: "訂單與收藏清單加上按鈕",
    left: "通知清單空白時還沒有按鈕",
  },
  { state: "unknown", text: "結帳頁不放推薦商品", did: "結帳頁拿掉推薦區" },
  { state: "done", text: "密碼至少十二個字", did: "註冊與改密碼都檢查長度" },
  { state: "unknown", text: "首頁橫幅在手機上也看得到", did: "橫幅改成會縮放" },
  { state: "done", text: "會員點數四捨五入到整數", did: "點數計算與顯示都改成整數" },
];

const PAGES =
  "首頁、商品頁、搜尋頁、收藏頁、訂單頁、會員頁、評論區、客服頁、庫存頁、報表頁、設定頁、通知頁、活動頁".split("、");
const WISHES = [
  ["載入時的骨架畫面還沒做", "鍵盤操作還沒檢查", "深色模式的對比還沒量", "錯誤訊息還沒翻成英文"],
  ["慢速網路還沒測", "列印樣式還沒做", "標題層級還沒整理", "圖示還沒換成新版"],
  ["單元測試還缺邊界情況", "平板寬度還沒檢查", "舊的樣式檔還沒刪", "載入速度還沒量"],
  ["捲動位置還沒記住", "焦點順序還沒確認", "長文字換行還沒處理", "重複的程式還沒合併"],
].flat();
const noise = (count) => WISHES.flatMap((wish) => PAGES.map((page) => `${page}的${wish}`)).slice(0, count);

const DAY = 86_400_000;
const START = Date.UTC(2026, 8, 1);

/** Saves the shop's history with `open` open items in all, and gives what a read of the user's decisions would answer. */
export function seedShop(Store, folder, open) {
  const root = join(folder, "cedar-shop");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "README.md"), "# Cedar Shop\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  const database = join(folder, "seed.sqlite");
  const store = new Store(database);
  store.updateProject(store.addProject("Cedar Shop", root).id, { status: "tracked" });
  let saved = 0;
  const save = (title, { decisions = [], nextSteps = [], closes = {} }) => {
    const at = new Date(START + saved * DAY).toISOString();
    saved += 1;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `work-${saved}`,
      title,
      summary: title,
      startedAt: at,
      completedAt: at,
      workSummary: { outcomes: [title], scope: [], decisions, verification: ["npm test 通過"], nextSteps },
      validationStatus: "passed",
      ...closes,
    });
    return { at, sessionId: result.session?.id ?? result.sessionId };
  };
  const itemOf = (sessionId, text) =>
    store.databaseHandle
      .prepare("SELECT id FROM outstanding_items WHERE source_session_id = ? AND text = ?")
      .get(sessionId, text).id;

  const others = noise(open - DECISIONS.filter(({ left }) => left).length);
  const share = Math.ceil(others.length / DECISIONS.length);
  const listed = DECISIONS.map(({ state, text, did, left, later, dropped }, index) => {
    const own = left ?? later ?? dropped;
    const rest = others.slice(index * share, (index + 1) * share);
    const half = Math.floor(rest.length / 2);
    const { at, sessionId } = save(did, {
      decisions: [{ text, origin: "user_requested" }],
      nextSteps: [...rest.slice(0, half), ...(own ? [own] : []), ...rest.slice(half)],
    });
    const parts = own ? [{ id: itemOf(sessionId, own), text: own }] : [];
    if (later) save(`${later}：做完了`, { closes: { resolvedOutstandingItemIds: [parts[0].id] } });
    if (dropped)
      store.databaseHandle.prepare("UPDATE outstanding_items SET status = 'not_needed' WHERE id = ?").run(parts[0].id);
    return { text, state, sessionId, decidedAt: at, left: parts };
  });
  const items = store.databaseHandle
    .prepare("SELECT COUNT(*) AS n FROM outstanding_items WHERE status = 'pending'")
    .get().n;
  store.close();
  return { root, database, listed, items };
}
