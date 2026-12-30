// Invented work of an invented shop, in both languages of the page.
const both = (zh, en) => ({ zh, en });

const TOTALS = both(
  "網頁和 API 的筆數一律給實際數字，不寫 100+",
  "The web page and the API always give the real count, never 100+",
);
const API_HALF = both("API 的清單仍回 100+，要改成實際筆數", "The API list still answers 100+; make it the real count");
const CENTS = both("訂單金額一律用整數分儲存", "Order amounts are always stored in whole cents");
const DATES = both("匯出檔的日期一律用 YYYY-MM-DD", "Dates in every export are YYYY-MM-DD");
const STOCK_EXPORT = both("庫存匯出的日期還沒改", "The stock export still writes the old date form");
const ORDER_EXPORT = both("訂單匯出的日期改成 YYYY-MM-DD", "Write YYYY-MM-DD in the order export");
const WORDING = both("改提示文字前先查用語表", "Look in the wording list before changing a message");
const COUPON = both("折價券過期後保留三十天再刪", "Keep an expired coupon for thirty days before deleting it");
const COUPON_STEP = both("排一個每天清過期折價券的工作", "Add a daily job that deletes expired coupons");
const BANNER = both("首頁橫幅在手機上也要看得到", "The home banner also shows on a phone");
const BANNER_STEP = both("平板直向的橫幅還會被切掉", "The banner is still cut off on an upright tablet");

const REFUND_STEP = both("退款金額還是小數", "Refund amounts are still decimals");
const PAGE_SIZE = both("清單每頁固定五十筆", "Every list shows fifty rows a page");

const STAY = both("運費的算法維持現狀", "Keep the way shipping is charged");

const user = (text) => ({ text });

export const SESSIONS = [
  {
    key: "wording",
    at: "2026-11-30T03:00:00.000Z",
    title: both("整理付款錯誤的提示文字", "Tidy the payment error messages"),
    summary: both("付款失敗的六種提示改成說得出下一步。", "Six payment errors now say what to do next."),
    decisions: [user(WORDING)],
  },
  {
    key: "banner",
    at: "2026-12-02T03:00:00.000Z",
    title: both("首頁橫幅在窄畫面顯示", "Show the home banner on narrow screens"),
    summary: both("手機寬度下橫幅改成兩行。", "The banner wraps to two lines on a phone."),
    decisions: [user(BANNER)],
    nextSteps: [BANNER_STEP],
  },
  {
    key: "cents",
    at: "2026-12-04T03:00:00.000Z",
    title: both("金額改成整數分", "Store amounts as whole cents"),
    summary: both(
      "訂單和報表的金額改成整數分，退款還沒改。",
      "Orders and reports store whole cents; refunds are still to do.",
    ),
    decisions: [user(CENTS)],
    nextSteps: [REFUND_STEP],
  },
  {
    key: "coupon",
    at: "2026-12-08T03:00:00.000Z",
    title: both("折價券過期規則", "Expiry rule for coupons"),
    summary: both("過期的折價券不再能結帳。", "An expired coupon no longer applies at checkout."),
    decisions: [user(COUPON), user(STAY)],
    nextSteps: [COUPON_STEP],
  },
  {
    key: "layout",
    at: "2026-12-12T03:00:00.000Z",
    title: both("首頁版面重排", "Rearrange the home page"),
    summary: both("首頁改成三段，橫幅併入第一段。", "The home page has three parts; the banner joined the first."),
    nextSteps: [both("補平板直向的版面", "Lay out the upright tablet")],
  },
  {
    key: "export",
    at: "2026-12-15T03:00:00.000Z",
    title: both("匯出檔日期格式", "Date form of the exports"),
    summary: both("客戶匯出改成 YYYY-MM-DD。", "The customer export writes YYYY-MM-DD."),
    decisions: [user(DATES)],
    nextSteps: [ORDER_EXPORT, STOCK_EXPORT],
  },
  {
    key: "web",
    at: "2026-12-18T03:00:00.000Z",
    title: both("清單筆數改成實際數字", "Real counts on the lists"),
    summary: both(
      "訂單頁和商品頁的筆數改成實際數字，API 那半還沒做。",
      "The order and product pages show the real count; the API half is still to do.",
    ),
    decisions: [
      user(TOTALS),
      user(CENTS),
      user(PAGE_SIZE),
      {
        text: both("計數查詢放在清單查詢後面跑", "Run the count after the list query"),
        origin: "agent_autonomous",
      },
    ],
    nextSteps: [API_HALF],
  },
  {
    key: "refund",
    at: "2026-12-22T03:00:00.000Z",
    title: both("退款金額改成整數分", "Store refunds as whole cents"),
    summary: both("退款也改成整數分，金額全部改完。", "Refunds store whole cents too, so every amount does."),
    closes: [REFUND_STEP],
  },
];

const part = (text, status = "pending") => ({ text, status });
export const DECISIONS = [
  { text: TOTALS, session: "web", followUp: { state: "open", parts: [part(API_HALF)] } },
  {
    text: DATES,
    session: "export",
    followUp: { state: "open", parts: [part(ORDER_EXPORT, "completed"), part(STOCK_EXPORT)] },
  },
  {
    text: CENTS,
    session: "cents",
    followUp: { state: "done", basis: "refund", parts: [part(REFUND_STEP, "completed")] },
  },
  { text: PAGE_SIZE, session: "web", followUp: { state: "done" } },
  { text: COUPON, session: "coupon", followUp: { state: "open", parts: [part(COUPON_STEP)] } },
  {
    text: BANNER,
    session: "banner",
    followUp: { state: "unknown", reason: "replaced", basis: "layout", parts: [part(BANNER_STEP, "superseded")] },
  },
  { text: STAY, session: "coupon", followUp: { state: "not_needed" } },
  { text: WORDING, session: "wording", followUp: { state: "rule" } },
];

const OLD = [
  both("商品圖片一律壓到 200 KB 以下", "Product pictures stay under 200 KB"),
  both("退款要寫原因才能送出", "A refund needs a reason before it is sent"),
  both("購物車最多放五十件", "A cart holds at most fifty items"),
  both("寄信失敗要重試三次", "Retry a failed e-mail three times"),
  both("搜尋結果依上架時間排", "Search results are ordered by listing date"),
  both("結帳頁不放推薦商品", "No suggested products on the checkout page"),
  both("後台登入要兩步驟驗證", "The back office needs two-step sign-in"),
  both("運費未滿一千元才收", "Charge shipping only under 1,000"),
];
/** Decisions whose record does not say who made them. */
export const UNMARKED = [
  {
    text: both("商品頁的按鈕改成兩欄", "Put the product page buttons in two columns"),
    session: "layout",
    origin: "unspecified",
  },
  { text: both("匯出檔加上店名", "Put the shop name in the export"), session: "export", origin: "unspecified" },
];
/** What decisions saved before the question existed look like. */
export const LEGACY = Array.from({ length: 48 }, (_, at) => ({
  text: OLD[at % OLD.length],
  session: SESSIONS[at % 3].key,
  at: new Date(Date.UTC(2026, 10, 28 - Math.floor(at / 3), 3)).toISOString(),
  followUp: { state: "unknown", reason: "unsaid" },
}));
