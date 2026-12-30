// Synthetic records only. Each row holds both languages of the documents, so the two sets cannot drift apart.

export const PROJECTS = [
  { folder: "bay-books", name: ["海灣書店", "Bay Books"] },
  { folder: "bike-rental", name: ["山城單車租借", "Hill Bike Rental"] },
];

/**
 * One row per piece of work, oldest first: `[key, project, daysAgo, hour, verification, files, texts, extra]`.
 * `texts` is `[[title, summary], [title, summary]]`; `extra` holds `after` (the key it continues), `decision`
 * and `open` (items left), each as `[zh-TW, en-US]`.
 */
export const WORKS = [
  [
    "catalog",
    0,
    25,
    11,
    "passed",
    ["src/catalog/list.ts", "src/catalog/filter.ts"],
    [
      ["書目清單加上分類篩選", "可以依分類與出版年份篩選。"],
      ["Filter the catalogue by category", "Readers can filter by category and year."],
    ],
  ],
  [
    "stations",
    1,
    25,
    16,
    "passed",
    ["src/stations/map.ts"],
    [
      ["租借站地圖", "地圖顯示每站還有幾台車。"],
      ["Map of rental stations", "The map shows how many bikes each station has."],
    ],
  ],
  [
    "cart",
    0,
    24,
    10,
    "passed",
    ["src/cart/cart.ts", "src/app.ts"],
    [
      ["購物車保留到下次造訪", "關掉瀏覽器後，購物車內容還在。"],
      ["Keep the cart between visits", "The cart survives closing the browser."],
    ],
    { open: [["舊版購物車資料還沒清除", "Old cart data is not cleaned up yet"]] },
  ],
  [
    "pay",
    0,
    23,
    15,
    "failed",
    ["src/checkout/payment.ts"],
    [
      ["串接新的金流服務", "測試環境付款成功，退款回呼失敗。"],
      ["Connect the new payment service", "Test payments work; the refund callback fails."],
    ],
    { decision: ["付款結果以伺服器回呼為準", "Trust the server callback for payment results"] },
  ],
  [
    "lock",
    1,
    22,
    9,
    "not_run",
    ["src/bikes/lock.ts"],
    [
      ["車鎖開關紀錄", "記下每次開鎖與上鎖的時間。"],
      ["Log bike lock events", "Every unlock and lock is recorded."],
    ],
    { open: [["車鎖離線時的補傳還沒做", "Upload after the lock comes back online is not built"]] },
  ],
  [
    "refund",
    0,
    21,
    14,
    "passed",
    ["src/checkout/payment.ts", "src/checkout/refund.ts"],
    [
      ["修好退款回呼", "退款狀態會正確更新，重送不會重複退款。"],
      ["Fix the refund callback", "Refund status updates; a repeated callback refunds once."],
    ],
    { after: "pay", decision: ["同一筆退款只處理一次", "Handle each refund only once"] },
  ],
  [
    "mail",
    0,
    19,
    17,
    "failed",
    ["src/mail/send.ts"],
    [
      ["訂單確認信寄不出去", "寄信服務拒絕舊的寄件網域。"],
      ["Order emails are not sent", "The mail service rejects the old sender domain."],
    ],
  ],
  [
    "price",
    1,
    18,
    11,
    "passed",
    ["src/rental/price.ts"],
    [
      ["租金改成以半小時計", "不足半小時以半小時計。"],
      ["Charge rentals by the half hour", "A part of a half hour counts as one."],
    ],
    { decision: ["金額一律用整數元計算", "Keep amounts as whole numbers"] },
  ],
  [
    "domain",
    0,
    17,
    10,
    "passed",
    ["src/mail/send.ts", "src/mail/templates.ts"],
    [
      ["確認信改用新網域", "新網域通過驗證，信件不再被退回。"],
      ["Send order emails from the new domain", "The new domain is verified and mail arrives."],
    ],
    { after: "mail", open: [["退信通知還沒接到後台", "Bounce notices do not reach the admin page yet"]] },
  ],
  [
    "search0",
    0,
    16,
    13,
    "not_run",
    ["src/search/index.ts", "src/app.ts"],
    [
      ["書名搜尋支援別名", "舊書名也能找到新版。"],
      ["Find books by former titles", "An old title finds the new edition."],
    ],
  ],
  [
    "deposit",
    1,
    16,
    18,
    "failed",
    ["src/rental/deposit.ts", "src/rental/price.ts"],
    [
      ["押金自動退還", "部分卡片的預授權沒有解除。"],
      ["Return deposits automatically", "Some cards keep the hold."],
    ],
    { open: [["部分卡片的押金預授權沒有解除", "Some cards still hold the deposit"]] },
  ],
  [
    "shipping",
    0,
    14,
    11,
    "passed",
    ["src/checkout/shipping.ts", "src/checkout/summary.ts"],
    [
      ["訂單頁加上運費試算", "結帳前就能看到運費，滿額免運的門檻寫在同一行。"],
      ["Show shipping cost on the order page", "Shipping is visible before checkout, next to the free-shipping limit."],
    ],
    { decision: ["運費由伺服器計算，前端不重算", "The server computes shipping; the page never recalculates it"] },
  ],
  [
    "hold",
    1,
    13,
    15,
    "passed",
    ["src/rental/deposit.ts"],
    [
      ["修好押金預授權解除", "改用授權代碼解除，三種卡片都通過。"],
      ["Release the deposit hold", "Release by authorisation code; three card types pass."],
    ],
    { after: "deposit" },
  ],
  [
    "points",
    0,
    12,
    16,
    "not_run",
    ["src/members/points.ts"],
    [
      ["舊會員點數轉換", "點數照一比一轉入新帳號。"],
      ["Move old member points", "Points move to the new account one to one."],
    ],
    { open: [["重複信箱的會員點數要人工核對", "Members with a repeated email need a manual check"]] },
  ],
  [
    "csvbug",
    0,
    11,
    10,
    "failed",
    ["src/stock/import.ts"],
    [
      ["盤點匯入失敗", "檔案有重複書號時整批中斷。"],
      ["Stock import fails", "A repeated ISBN stops the whole file."],
    ],
  ],
  [
    "tz",
    0,
    4,
    6,
    "not_run",
    ["src/report/daily.ts", "src/report/range.ts", "src/app.ts"],
    [
      ["修正報表的時區換算", "每日報表改用店家所在時區切日，跨日的案例還沒測。"],
      [
        "Fix report time zone conversion",
        "Daily reports split days in the store's time zone. Day boundaries are still untested.",
      ],
    ],
    {
      decision: ["時間戳記只在格式化時轉換", "Convert timestamps only when formatting"],
      open: [["日光節約時間的切日案例還沒測", "Daylight saving day boundaries are not tested yet"]],
    },
  ],
  [
    "login",
    0,
    3,
    11,
    "passed",
    ["src/members/login.ts", "src/mail/send.ts", "src/app.ts"],
    [
      ["登入改成電子郵件驗證碼", "使用者輸入信箱後收到六位數驗證碼。"],
      ["Sign in with an email code", "Users type their email and receive a six-digit code."],
    ],
    {
      decision: ["不再支援密碼登入", "Drop password sign-in"],
      open: [["寄信範本加上深色樣式", "Add a dark style to the email template"]],
    },
  ],
  [
    "csv",
    0,
    3,
    16,
    "passed",
    ["src/stock/import.ts", "src/stock/preview.ts"],
    [
      ["庫存匯入支援 CSV", "匯入前先顯示預覽，重複的書號合併數量。"],
      ["Import stock from CSV", "A preview comes first; repeated ISBNs add up."],
    ],
    { after: "csvbug", decision: ["匯入失敗時整批不寫入", "A failed import writes nothing"] },
  ],
  [
    "report2",
    1,
    3,
    18,
    "passed",
    ["src/reports/usage.ts"],
    [
      ["每月租借統計", "可以看每站每月的租借次數。"],
      ["Monthly rental figures", "Rentals per station and month are listed."],
    ],
    { open: [["統計匯出成試算表還沒做", "Spreadsheet export of the figures is not built"]] },
  ],
  [
    "gps",
    1,
    2,
    9,
    "failed",
    ["src/bikes/position.ts", "src/stations/map.ts"],
    [
      ["車輛位置更新太慢", "訊號差的路段，位置停在五分鐘前。"],
      ["Bike positions lag", "In weak signal the position is five minutes old."],
    ],
    { open: [["山區路段的定位還是不穩", "Positions in the hills are still unstable"]] },
  ],
  [
    "search",
    0,
    2,
    13,
    "passed",
    ["src/search/index.ts", "src/search/box.ts", "src/app.ts"],
    [
      ["首頁搜尋改成邊打邊找", "輸入停頓 300 毫秒後查詢，清空就回到推薦清單。"],
      ["Search the home page while typing", "A query runs 300 ms after typing stops; clearing shows the picks again."],
    ],
    { after: "search0", decision: ["搜尋字串留在網址上", "Keep the search text in the address"] },
  ],
  [
    "receipt",
    0,
    2,
    17,
    "passed",
    ["src/checkout/summary.ts", "src/mail/templates.ts"],
    [
      ["收據可以下載 PDF", "訂單頁多一個下載收據的按鈕。"],
      ["Download receipts as PDF", "The order page has a receipt button."],
    ],
  ],
  [
    "retry",
    1,
    1,
    10,
    "passed",
    ["src/bikes/lock.ts"],
    [
      ["開鎖失敗自動重試", "重試三次仍失敗才請使用者聯絡店家。"],
      ["Retry a failed unlock", "After three tries the rider is asked to call."],
    ],
    { after: "lock" },
  ],
  [
    "dst",
    0,
    1,
    14,
    "passed",
    ["src/report/range.ts", "src/report/daily.ts"],
    [
      ["時區換算補上跨日測試", "跨日與月底的切日案例都通過。"],
      ["Add day boundary tests for time zones", "Midnight and month-end cases pass."],
    ],
    { after: "tz", decision: ["測試資料固定用店家所在時區", "Test data uses the store's time zone"] },
  ],
  [
    "cache",
    0,
    1,
    15,
    "not_run",
    ["src/catalog/list.ts", "src/app.ts"],
    [
      ["書目清單加上快取", "熱門分類第二次開啟不再查資料庫。"],
      ["Cache the catalogue list", "A popular category no longer queries twice."],
    ],
    { open: [["庫存變動後快取要跟著清掉", "Clear the cache when stock changes"]] },
  ],
  [
    "coupon",
    0,
    1,
    17,
    "failed",
    ["src/checkout/summary.ts", "src/checkout/coupon.ts"],
    [
      ["折價券重複套用", "同一張券在兩個分頁可以各用一次。"],
      ["Coupons apply twice", "One coupon can be used once in each of two tabs."],
    ],
    { open: [["折價券要在伺服器端鎖定", "Lock a coupon on the server"]] },
  ],
  [
    "night",
    1,
    1,
    19,
    "passed",
    ["src/rental/price.ts", "src/reports/usage.ts"],
    [
      ["夜間費率", "晚上十點後改用夜間費率。"],
      ["Night rate", "After 10 pm the night rate applies."],
    ],
  ],
  [
    "a11y",
    0,
    1,
    20,
    "passed",
    ["src/search/box.ts"],
    [
      ["搜尋框的鍵盤操作", "方向鍵可以選結果，Esc 清空。"],
      ["Keyboard control of the search box", "Arrows pick a result; Escape clears."],
    ],
    { after: "search" },
  ],
  [
    "lockfix",
    0,
    0,
    7,
    "passed",
    ["src/checkout/coupon.ts", "src/checkout/payment.ts"],
    [
      ["折價券改在伺服器鎖定", "結帳開始時鎖住，取消後十分鐘釋放。"],
      ["Lock coupons on the server", "Locked at checkout, released ten minutes after cancel."],
    ],
    { after: "coupon", decision: ["折價券鎖定十分鐘", "Hold a coupon for ten minutes"] },
  ],
  [
    "stockalert",
    0,
    0,
    9,
    "not_run",
    ["src/stock/alert.ts", "src/mail/send.ts"],
    [
      ["到貨通知", "缺貨的書到貨時寄信給登記的人。"],
      ["Back-in-stock emails", "Readers who asked get an email when it arrives."],
    ],
    { open: [["到貨通知一次寄太多會被擋", "Sending many notices at once gets blocked"]] },
  ],
];

/**
 * `[project, work key, kind, [title, body] per language]`, in the order they are recorded. The first project's come
 * last, so the entry the page opens with is one of its own: the knowledge pages tab keeps that entry's project.
 */
export const KNOWLEDGE = [
  [
    1,
    "hold",
    "gotcha",
    [
      ["解除預授權要用授權代碼", "用訂單編號解除，部分卡片不會生效。"],
      ["Release holds by authorisation code", "Releasing by order number fails on some cards."],
    ],
  ],
  [
    1,
    "price",
    "decision",
    [
      ["金額用整數元儲存", "避免小數進位在帳單上出現差一元。"],
      ["Store amounts as whole units", "Avoids one-unit differences from rounding."],
    ],
  ],
  [
    1,
    "retry",
    "procedure",
    [
      ["車鎖沒回應時的處理", "重試三次，仍失敗就顯示店家電話。"],
      ["When a lock does not answer", "Try three times, then show the shop's number."],
    ],
  ],
  [
    0,
    "tz",
    "gotcha",
    [
      ["時間戳記只在顯示時轉換時區", "資料庫一律存 UTC；轉換放在格式化函式。"],
      ["Convert time zones only for display", "Store UTC; convert in the formatting function."],
    ],
  ],
  [
    0,
    "csv",
    "decision",
    [
      ["匯入一律先預覽再寫入", "預覽與寫入共用同一套檢查。"],
      ["Preview every import before writing", "The preview and the write share one set of checks."],
    ],
  ],
  [
    0,
    "refund",
    "gotcha",
    [
      ["金流回呼可能重送", "用交易編號去重，不靠收到的次數。"],
      ["Payment callbacks can repeat", "Deduplicate by transaction number, not by count."],
    ],
  ],
  [
    0,
    "domain",
    "procedure",
    [
      ["換寄件網域的步驟", "先設定網域驗證紀錄，確認通過後才切換。"],
      ["Changing the sender domain", "Add the verification records and switch once they pass."],
    ],
  ],
  [
    0,
    "shipping",
    "decision",
    [
      ["金額只由伺服器計算", "前端只顯示伺服器回傳的金額。"],
      ["Only the server computes amounts", "The page shows what the server returns."],
    ],
  ],
  [
    0,
    "search",
    "pattern",
    [
      ["打字中的查詢要能取消", "新查詢送出前取消舊的，避免舊結果蓋掉新結果。"],
      ["Cancel the query in flight", "Cancel the old request so it cannot overwrite the new one."],
    ],
  ],
  [
    0,
    "cart",
    "pattern",
    [
      ["本機資料要帶版本號", "讀到舊版本就轉換，不直接丟掉。"],
      ["Version locally stored data", "Convert an old version instead of dropping it."],
    ],
  ],
];

/** Knowledge pages of the first project: `[slug, name, question, [heading, content], source key]` per language. */
export const PAGES = [
  [
    "architecture",
    "login",
    [
      ["架構與慣例", "這個專案的架構、模組分工與開發慣例是什麼？", "一句話", "顧客只需要信箱就能下單與查詢訂單。"],
      [
        "Architecture and conventions",
        "How is this project built, and which conventions does it follow?",
        "In one line",
        "Customers need only an email address to order and to follow an order.",
      ],
    ],
  ],
  [
    "pitfalls",
    "refund",
    [
      ["常見陷阱", "這個專案最常踩到的問題是什麼？", "付款回呼", "回呼可能重送，一律用交易編號去重。"],
      [
        "Common pitfalls",
        "Which mistakes come up most often here?",
        "Payment callbacks",
        "Callbacks can repeat, so deduplicate by transaction number.",
      ],
    ],
  ],
  [
    "in-progress",
    "coupon",
    [
      ["進行中的工作", "目前還有哪些事沒做完？", "結帳", "折價券鎖定已上線，快取清除還沒做。"],
      [
        "Work in progress",
        "What is still unfinished?",
        "Checkout",
        "Coupon locking has shipped; clearing the cache is not done.",
      ],
    ],
  ],
];

/** Lessons an Agent proposed and nobody has reviewed: `[work key, [title, body, rationale] per language]`. */
export const CANDIDATES = [
  [
    "login",
    [
      ["驗證碼十分鐘後失效", "超過時間要重新寄送。", "登入修改時確認過"],
      ["Sign-in codes expire after ten minutes", "Send a new one after that.", "Confirmed while changing sign-in"],
    ],
  ],
  [
    "csvbug",
    [
      ["書號比對前先去掉連字號", "同一本書有兩種寫法。", "匯入失敗的原因"],
      ["Strip hyphens before comparing ISBNs", "One book is written two ways.", "Why the import failed"],
    ],
  ],
  [
    "search",
    [
      ["中文輸入組字中不送查詢", "組字結束才查。", "搜尋修改時發現"],
      ["Do not query while an input method composes", "Query when composition ends.", "Found while changing search"],
    ],
  ],
];

/** This week's report, one block per piece of work: `[[title, detail] per language, keys]`. */
export const REPORT_WORKS = [
  [
    [
      ["登入改成電子郵件驗證碼", "使用者輸入信箱就能收到驗證碼，不必記密碼。"],
      ["Sign in with an email code", "Users type their email and get a code; there is no password to remember."],
    ],
    ["login"],
  ],
  [
    [
      ["庫存匯入支援 CSV", "匯入前先看預覽，重複的書號合併數量。"],
      ["Import stock from CSV", "A preview comes first, and repeated ISBNs add up."],
    ],
    ["csv"],
  ],
  [
    [
      ["首頁搜尋邊打邊找", "停止輸入後自動查詢，也能用鍵盤選結果。"],
      ["Search while typing", "The query runs when typing stops, and the keyboard picks results."],
    ],
    ["search", "a11y"],
  ],
  [
    [
      ["折價券只能用一次", "改在伺服器鎖定，兩個分頁不能再各用一次。"],
      ["A coupon works once", "The server locks it, so two tabs can no longer both use it."],
    ],
    ["coupon", "lockfix"],
  ],
  [
    [
      ["租借服務改善", "開鎖失敗會重試，新增夜間費率與每月統計。"],
      ["Rental service", "Unlocks retry, and a night rate and monthly figures were added."],
    ],
    ["retry", "night", "report2"],
  ],
  [
    [
      ["報表時區換算", "每日報表改用店家所在時區切日，跨日與月底的案例都通過。"],
      ["Report time zones", "Daily reports split days in the store's time zone; day boundary tests pass."],
    ],
    ["tz", "dst"],
  ],
];

const REPORT = [
  {
    title: "海灣書店與山城單車租借這一週",
    summary: "登入不再需要密碼，庫存可以用 CSV 匯入，首頁搜尋邊打邊找。折價券重複套用與報表時區都修好了。",
    decision: "少一組密碼要保管，也少一條忘記密碼的流程。",
  },
  {
    title: "Bay Books and Hill Bike Rental this week",
    summary:
      "Sign-in needs no password, stock imports from CSV and search runs while typing. Double coupons and report time zones are fixed.",
    decision: "One password less to keep, and no reset flow.",
  },
];

/** The words the walkthroughs look for and the rows the server writes, in one language. */
export function contentFor(locale) {
  const i = locale === "zh-TW" ? 0 : 1;
  const works = WORKS.map(([key, project, daysAgo, hour, verification, files, texts, extra = {}]) => ({
    key,
    project,
    daysAgo,
    hour,
    verification,
    files,
    title: texts[i][0],
    summary: texts[i][1],
    after: extra.after,
    decision: extra.decision?.[i],
    open: (extra.open ?? []).map((item) => item[i]),
  }));
  const work = (key) => works.find((item) => item.key === key);
  return {
    projects: PROJECTS.map(({ folder, name }) => ({ folder, name: name[i] })),
    works,
    knowledge: KNOWLEDGE.map(([project, key, kind, texts]) => ({
      project,
      key,
      kind,
      title: texts[i][0],
      body: texts[i][1],
    })),
    pages: PAGES.map(([slug, key, texts]) => {
      const [title, question, heading, content] = texts[i];
      return { slug, key, title, question, heading, content };
    }),
    candidates: CANDIDATES.map(([key, texts]) => {
      const [title, body, rationale] = texts[i];
      return { key, title, body, rationale };
    }),
    report: {
      ...REPORT[i],
      works: REPORT_WORKS.map(([texts, keys]) => ({ title: texts[i][0], detail: texts[i][1], keys })),
    },
    // What the walkthroughs search for and open.
    query: ["時區", "time zone"][i],
    searched: work("tz").title,
    openItem: work("login").open[0],
    pageSource: work("login").title,
  };
}
