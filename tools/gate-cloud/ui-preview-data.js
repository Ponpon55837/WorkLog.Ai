// 三份預覽共用的虛構資料。時間以 2026-12-25（週五）14:30 為「現在」。不要改內容，可以加排版用的衍生值。
window.DATA = {
  now: "2026-12-25T14:30",
  projects: [
    { id: "shop", name: "海灣書店", path: "bay-books" },
    { id: "cal", name: "雲雀行事曆", path: "lark-calendar" },
    { id: "cli", name: "潮汐命令列", path: "tide-cli" },
  ],
  // kind: decision 等你確認的決策｜stale 知識可能過時｜candidate 知識候選｜open 未結項
  attention: [
    { id: "a1", kind: "decision", project: "shop", title: "登入改成電子郵件驗證碼，不再支援密碼", why: "Agent 自己決定的，還沒有人確認", session: "s1", at: "2026-12-25T11:52" },
    { id: "a2", kind: "stale", project: "shop", title: "購物車放在瀏覽器，不存伺服器", why: "昨天的工作改了 src/cart/store.ts，這條知識可能不成立了", knowledge: "k3", session: "s5", at: "2026-12-24T17:20" },
    { id: "a3", kind: "candidate", project: "cal", title: "重複事件一律用當地時間展開", why: "從一次修正整理出來的候選，等你採納", session: "s3", at: "2026-12-25T09:40" },
    { id: "a4", kind: "open", project: "cli", title: "補上 Windows 路徑過長的測試", why: "結案時留下，已經 6 天", session: "s9", at: "2026-12-19T18:05" },
  ],
  // verify: passed｜partial｜failed｜not_run
  sessions: [
    { id: "s1", project: "shop", title: "登入改成電子郵件驗證碼", at: "2026-12-25T11:52", minutes: 95, agent: "Claude", verify: "partial",
      summary: "使用者輸入信箱後收到六位數驗證碼，十分鐘內有效。舊的密碼欄位與忘記密碼流程已移除，原本的帳號第一次登入時會自動轉換。",
      done: ["驗證碼的產生、寄送與過期", "同一信箱一分鐘只能要一次", "舊帳號第一次登入自動轉換"],
      decisions: [{ text: "不再支援密碼登入", why: "客服信有四成是忘記密碼，驗證碼可以整段拿掉", origin: "Agent 自主決定", status: "待確認" }, { text: "驗證碼十分鐘過期", why: "寄信最慢約兩分鐘，留足時間又不會太長", origin: "使用者要求", status: "已確認" }],
      checks: ["單元測試 84 項通過", "手動走過三種信箱"], gaps: ["還沒在實際的 iPhone 上試過自動帶入驗證碼"],
      files: ["src/auth/code.ts", "src/auth/login-page.tsx", "src/mail/templates/code.html", "db/migrations/031_login_codes.sql", "tests/auth/code.test.ts"], filesTotal: 14, next: ["在 iPhone 上試自動帶入"], knowledge: ["k1"], related: ["s6"] },
    { id: "s2", project: "cli", title: "同步中斷後可以從斷點接續", at: "2026-12-25T10:18", minutes: 62, agent: "Codex", verify: "passed",
      summary: "上傳到一半斷線，下次執行會從最後一個確認過的區塊開始，不用整份重傳。1 GB 的檔案在中斷三次的情況下，總傳輸量從 3.1 GB 降到 1.0 GB。",
      done: ["每個區塊記下校驗碼", "啟動時找出最後確認的區塊"], decisions: [{ text: "區塊固定 8 MB", why: "再小請求數太多，再大重傳成本高", origin: "Agent 建議", status: "已確認" }],
      checks: ["中斷測試 40 次全部接續成功"], gaps: [], files: ["src/sync/resume.ts", "src/sync/chunk.ts", "tests/sync/resume.test.ts"], filesTotal: 6, next: [], knowledge: ["k7"], related: ["s9"] },
    { id: "s3", project: "cal", title: "修正日光節約時間讓重複事件差一小時", at: "2026-12-25T09:40", minutes: 48, agent: "Claude", verify: "passed",
      summary: "每週會議在換季後會提早或延後一小時。原因是用世界標準時間展開重複規則；現在改用事件所在地的時間展開，再換算。",
      done: ["改用當地時間展開", "補上換季前後的案例"], decisions: [{ text: "重複規則以當地時間為準", why: "人記得的是「每週五下午三點」，不是某個時差", origin: "使用者要求", status: "已確認" }],
      checks: ["六個時區、兩次換季，共 312 個案例通過"], gaps: [], files: ["src/recurrence/expand.ts", "tests/recurrence/dst.test.ts"], filesTotal: 4, next: [], knowledge: ["k5"], related: ["s7"] },
    { id: "s4", project: "shop", title: "結帳頁載入時間從 2.8 秒降到 0.9 秒", at: "2026-12-24T18:46", minutes: 130, agent: "Claude", verify: "passed",
      summary: "運費試算原本在畫面出現前就全部算完。現在先顯示商品與金額，運費算好再補上；字型也改成只載入用得到的字。",
      done: ["運費改成畫面出來後才算", "字型只載入用到的字"], decisions: [], checks: ["三種網速各量 20 次"], gaps: [], files: ["src/checkout/page.tsx", "src/checkout/shipping.ts"], filesTotal: 9, next: [], knowledge: ["k2"], related: ["s5"] },
    { id: "s5", project: "shop", title: "購物車換電腦也看得到", at: "2026-12-24T17:20", minutes: 74, agent: "Codex", verify: "failed",
      summary: "登入後把瀏覽器裡的購物車併進帳號。併入時同一本書的數量會相加，但測試發現兩個分頁同時操作會重複加一次，這版先不上線。",
      done: ["登入時合併購物車"], decisions: [{ text: "同一本書數量相加", why: "寧可多一本讓人刪，也不要少一本", origin: "使用者要求", status: "已確認" }],
      checks: ["兩個分頁同時操作：失敗"], gaps: ["重複加一次的問題還沒解決"], files: ["src/cart/store.ts", "src/cart/merge.ts", "tests/cart/merge.test.ts"], filesTotal: 7, next: ["解決兩個分頁重複加一次"], knowledge: ["k3"], related: ["s4"] },
    { id: "s6", project: "shop", title: "整理寄信範本，深色信箱也看得清楚", at: "2026-12-24T14:05", minutes: 40, agent: "Claude", verify: "passed", summary: "七封系統信改用同一個外框，補上深色信箱的配色。", done: ["合併七份範本"], decisions: [], checks: ["四種信箱截圖比對"], gaps: [], files: ["src/mail/layout.html"], filesTotal: 8, next: [], knowledge: [], related: ["s1"] },
    { id: "s7", project: "cal", title: "行事曆匯入支援 Outlook 的時區名稱", at: "2026-12-24T11:30", minutes: 55, agent: "Codex", verify: "passed", summary: "Outlook 用自己的時區名稱，原本會被當成世界標準時間。加上對照表，認不得的名稱會提醒使用者選擇。", done: ["時區名稱對照"], decisions: [{ text: "認不得時請使用者選，不猜", why: "猜錯會讓整份行事曆偏移而且看不出來", origin: "Agent 建議", status: "已確認" }], checks: ["38 份範例檔"], gaps: [], files: ["src/import/ics.ts", "src/import/tz-names.ts"], filesTotal: 5, next: [], knowledge: ["k6"], related: ["s3"] },
    { id: "s8", project: "shop", title: "查了三家金流的退款規則", at: "2026-12-23T16:10", minutes: 35, agent: "Claude", verify: "not_run", summary: "只做調查，沒有改程式。三家都支援部分退款，但只有一家能在 90 天後退。", done: ["整理比較表"], decisions: [], checks: [], gaps: [], files: [], filesTotal: 0, next: ["決定用哪一家"], knowledge: [], related: [] },
    { id: "s9", project: "cli", title: "忽略規則支援萬用字元", at: "2026-12-19T18:05", minutes: 88, agent: "Codex", verify: "partial", summary: "忽略清單可以寫 build/** 這種規則，順序和 Git 一致，後面的規則蓋過前面的。", done: ["規則解析與比對"], decisions: [{ text: "規則順序照 Git 的做法", why: "使用者已經習慣，不必另外學", origin: "Agent 建議", status: "已確認" }], checks: ["120 條規則比對"], gaps: ["Windows 路徑過長的情況沒有測"], files: ["src/ignore/match.ts"], filesTotal: 5, next: ["補上 Windows 路徑過長的測試"], knowledge: ["k8"], related: ["s2"] },
    { id: "s10", project: "cal", title: "拖曳調整事件長度", at: "2026-12-18T15:22", minutes: 110, agent: "Claude", verify: "passed", summary: "事件下緣可以拖，15 分鐘一格，按住 Alt 可以細調到 5 分鐘。", done: ["拖曳與鍵盤操作"], decisions: [], checks: ["鍵盤與觸控各走一次"], gaps: [], files: ["src/week/drag.ts"], filesTotal: 6, next: [], knowledge: [], related: [] },
  ],
  // 90 天的每日工作筆數（最後一筆是今天）
  daily: [2,0,3,1,4,0,0,2,5,3,1,2,0,0,1,3,3,6,2,0,1,4,2,2,3,1,0,0,5,4,2,3,1,0,0,2,3,7,4,2,0,1,1,3,5,2,3,0,0,4,2,1,3,6,0,0,2,3,4,1,2,0,0,3,3,2,5,1,0,1,4,3,2,2,6,0,0,3,1,4,5,3,1,0,2,2,1,4,4,3],
  // status: active｜stale；confirms/refutes 是之後工作回報「有用」「不成立」的次數
  knowledge: [
    { id: "k1", project: "shop", kind: "決策", title: "登入只用信箱驗證碼", body: "帳號沒有密碼。任何需要確認身分的流程都寄驗證碼，十分鐘過期，同一信箱一分鐘只能要一次。", applies: ["src/auth/**"], status: "active", confirms: 1, refutes: 0, sources: ["s1"], updated: "2026-12-25" },
    { id: "k2", project: "shop", kind: "慣例", title: "結帳頁先顯示金額，運費算好再補", body: "結帳頁不能等運費。先畫商品與小計，運費區塊保留高度，算好直接填入，避免畫面跳動。", applies: ["src/checkout/**"], status: "active", confirms: 3, refutes: 0, sources: ["s4"], updated: "2026-12-24" },
    { id: "k3", project: "shop", kind: "事實", title: "購物車放在瀏覽器，不存伺服器", body: "購物車內容只在瀏覽器裡，換電腦就看不到。", applies: ["src/cart/**"], status: "stale", confirms: 4, refutes: 1, sources: ["s4", "s5"], updated: "2026-11-02", staleWhy: "12 月 24 日的工作改了 src/cart/store.ts" },
    { id: "k4", project: "shop", kind: "注意", title: "庫存數字最多延遲五分鐘", body: "庫存從倉儲系統每五分鐘同步一次。下單時要重新確認，不能相信畫面上的數字。", applies: ["src/stock/**"], status: "active", confirms: 6, refutes: 0, sources: ["s8"], updated: "2026-10-30" },
    { id: "k5", project: "cal", kind: "決策", title: "重複事件以當地時間展開", body: "先用事件所在地的時間展開每一次，再換算成使用者看到的時間。", applies: ["src/recurrence/**"], status: "active", confirms: 2, refutes: 0, sources: ["s3"], updated: "2026-12-25" },
    { id: "k6", project: "cal", kind: "慣例", title: "認不得的時區要問，不要猜", body: "匯入時遇到不認得的時區名稱，列出來請使用者選，並記住這次的選擇。", applies: ["src/import/**"], status: "active", confirms: 1, refutes: 0, sources: ["s7"], updated: "2026-12-24" },
    { id: "k7", project: "cli", kind: "事實", title: "上傳以 8 MB 為一塊，可從任一塊接續", body: "每塊各有校驗碼。接續時只看伺服器確認過的最後一塊。", applies: ["src/sync/**"], status: "active", confirms: 1, refutes: 0, sources: ["s2"], updated: "2026-12-25" },
    { id: "k8", project: "cli", kind: "慣例", title: "忽略規則的順序照 Git", body: "後面的規則蓋過前面的；驚嘆號開頭代表不要忽略。", applies: ["src/ignore/**"], status: "active", confirms: 2, refutes: 0, sources: ["s9"], updated: "2026-12-19" },
  ],
  // 知識頁：整理過的長文，每段有來源
  pages: [
    { id: "p1", project: "shop", title: "登入與帳號怎麼運作", version: 4, updated: "2026-12-25", unread: 0, sections: [
      { heading: "一句話", text: "顧客只需要信箱。每次登入寄一組六位數驗證碼，沒有密碼，也沒有忘記密碼。", sources: ["s1"] },
      { heading: "登入的步驟", text: "輸入信箱後，系統先看一分鐘內有沒有寄過，有就沿用同一組，避免顧客收到兩封不知道用哪一封。驗證碼十分鐘內有效，輸入錯五次要重新索取。\n\n成功後會在這台裝置記住三十天。換裝置或清除資料時，重新寄一次即可。", sources: ["s1", "s6"] },
      { heading: "舊帳號怎麼辦", text: "原本用密碼的帳號不需要做任何事。第一次用驗證碼登入時，系統會把舊的密碼資料刪掉，訂單與地址都保留。", sources: ["s1"] },
      { heading: "還沒確定的事", text: "iPhone 的自動帶入驗證碼還沒有在實機上試過。在確認之前，不要在說明文字裡提到這個功能。", sources: ["s1"] } ] },
    { id: "p2", project: "shop", title: "結帳與運費", version: 7, updated: "2026-12-24", unread: 1, sections: [{ heading: "一句話", text: "結帳頁先讓人看到要付多少錢，運費算好再補上，畫面不跳動。", sources: ["s4"] }, { heading: "為什麼這樣做", text: "運費要問外部服務，最慢要兩秒。過去等它回來才顯示整頁，有兩成的人在這裡離開。", sources: ["s4"] }] },
    { id: "p3", project: "cal", title: "時間與時區的規則", version: 3, updated: "2026-12-25", unread: 0, sections: [{ heading: "一句話", text: "人記得的是當地時間，所以儲存與展開都以當地時間為準。", sources: ["s3", "s7"] }, { heading: "匯入別家的行事曆", text: "時區名稱先查對照表，查不到就請使用者選，不猜。", sources: ["s7"] }] },
    { id: "p4", project: "cli", title: "同步怎麼保證不漏不重", version: 2, updated: "2026-12-25", unread: 0, sections: [{ heading: "一句話", text: "每 8 MB 一塊，每塊各自確認；中斷後從最後確認的一塊接續。", sources: ["s2"] }] },
  ],
};
