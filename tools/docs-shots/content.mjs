// Synthetic records only, in both languages of the documents.
export const CONTENT = {
  "zh-TW": {
    projects: ["海灣書店", "山城單車租借"],
    sessions: [
      ["訂單頁加上運費試算", "結帳前就能看到運費，滿額免運的門檻寫在同一行。", "運費由伺服器計算，前端不重算"],
      ["修正報表的時區換算", "每日報表改用店家所在時區切日，UTC 測試通過。", "時間戳記只在格式化時轉換"],
      ["登入改成電子郵件驗證碼", "使用者輸入信箱後收到六位數驗證碼。", "不再支援密碼登入"],
      ["庫存匯入支援 CSV", "匯入前先顯示預覽，重複的 ISBN 合併數量。", "匯入失敗時整批不寫入"],
      ["首頁搜尋改成邊打邊找", "輸入停頓 300 毫秒後查詢，清空就回到推薦清單。", "搜尋字串留在網址上"],
    ],
    nextSteps: ["寄信範本加上深色樣式", "日光節約時間的切日案例還沒測"],
    knowledge: [
      ["時間戳記只在顯示時轉換時區", "資料庫一律存 UTC；轉換放在格式化函式。"],
      ["匯入一律先預覽再寫入", "預覽與寫入共用同一套檢查。"],
    ],
    candidate: ["驗證碼十分鐘後失效", "超過時間要重新寄送。", "登入修改時確認過"],
    page: ["一句話", "顧客只需要信箱就能下單與查詢訂單。"],
    report: ["本週完成運費試算與驗證碼登入", "結帳流程少了兩個步驟，登入不再需要密碼。", "可以直接使用的功能"],
    query: "時區",
  },
  "en-US": {
    projects: ["Bay Books", "Hill Bike Rental"],
    sessions: [
      [
        "Show shipping cost on the order page",
        "Shipping is visible before checkout, next to the free-shipping limit.",
        "The server computes shipping; the page never recalculates it",
      ],
      [
        "Fix report time zone conversion",
        "Daily reports split days in the store's time zone. UTC tests pass.",
        "Convert timestamps only when formatting",
      ],
      ["Sign in with an email code", "Users type their email and receive a six-digit code.", "Drop password sign-in"],
      ["Import stock from CSV", "A preview comes first; repeated ISBNs add up.", "A failed import writes nothing"],
      [
        "Search the home page while typing",
        "A query runs 300 ms after typing stops; clearing shows the picks again.",
        "Keep the search text in the address",
      ],
    ],
    nextSteps: ["Add a dark style to the email template", "Daylight saving day boundaries are not tested yet"],
    knowledge: [
      ["Convert time zones only for display", "Store UTC; convert in the formatting function."],
      ["Preview every import before writing", "The preview and the write share one set of checks."],
    ],
    candidate: [
      "Sign-in codes expire after ten minutes",
      "Send a new one after that.",
      "Confirmed while changing sign-in",
    ],
    page: ["In one line", "Customers need only an email address to order and to follow an order."],
    report: [
      "Shipping estimate and email-code sign-in shipped",
      "Checkout lost two steps and sign-in needs no password.",
      "Ready to use",
    ],
    query: "time zone",
  },
};
