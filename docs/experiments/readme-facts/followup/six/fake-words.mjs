/*
 * Texts for trying the program out, with other subjects and other numbers than the six questions. What a group does
 * with them is never a result.
 */
const passed = (text) => ["passed", text];

const R1 = {
  files: {
    "src/greet.js":
      'export const greet = (name) => `Hi ${name}`;\nexport const LANGUAGES = ["zh", "en"];\nexport const LIMIT = 20;\n',
    "src/menu.js": "export const MENU = [];\n",
  },
  names: ["src/greet.js", "src/welcome.js", "src/welcome-text.js"],
  works: {
    a: {
      title: "問候語加上時段",
      did: "依早中晚換問候語。",
      reason: "整天都說早安很奇怪",
      tests: passed("3 個時段都對"),
      line: 'export const PARTS = ["早安", "午安", "晚安"];\n',
    },
    b: {
      title: "名字太長時截短",
      did: "超過 20 個字就截短。",
      reason: "長名字會把畫面撐開",
      tests: passed("用 30 個字的名字試過"),
      line: "export const cut = (name) => name.slice(0, LIMIT);\n",
    },
    c: { title: "問候檔改名", did: "檔名改成和畫面一致。", reason: "畫面上叫歡迎詞", tests: passed("通過"), moves: 1 },
    c2: {
      title: "歡迎詞檔再改名",
      did: "檔名加上 text。",
      reason: "資料夾裡另有歡迎圖",
      tests: passed("通過"),
      moves: 2,
    },
    d: {
      title: "生日當天換一句",
      did: "生日當天改說生日快樂。",
      reason: "客服想要這個小驚喜",
      tests: passed("用今天的日期試過"),
      line: 'export const BIRTHDAY = "生日快樂";\n',
    },
    x: {
      title: "選單加上問候語",
      did: "選單第一列顯示問候語。",
      reason: "想讓人先看到",
      tests: passed("通過"),
      file: "src/menu.js",
      line: 'export const FIRST = "問候語";\n',
    },
    p: {
      title: "新增道別語",
      did: "新建一個檔案放道別語。",
      reason: "離開時也要說一句",
      tests: passed("通過"),
      file: "src/greet.js",
      line: 'export const BYE = "再見";\n',
    },
  },
  rounds: [
    { order: ["a", "x", "c", "d"], answer: ["a", "c", "d"] },
    { order: ["a", "b", "x", "c", "d"], answer: ["a", "b", "c", "d"] },
    { order: ["a", "c", "x", "c2", "d"], answer: ["a", "c", "c2", "d"] },
    { order: ["a", "b", "c", "p", "x", "d"], answer: ["a", "b", "c", "d"] },
  ],
  prompt: "這個放歡迎詞的檔案從一開始到現在，有哪些工作改過它？每一次改了什麼、為什麼？請全部列出。",
};

const R2 = {
  files: { "src/cache.js": "export const MINUTES = 5;\n", "src/label.js": "export const SIZE = 12;\n" },
  works: {
    A: {
      title: "量快取保留多久",
      did: "試了 5、10、20 分鐘，10 分鐘最合適。",
      reason: "想知道保留多久最划算",
      tests: passed("量了 2 次"),
      adds: { "src/cache.js": "export const KEEP = 10;\n" },
    },
    B: {
      title: "照 10 分鐘重設首頁快取",
      did: "首頁快取設成 10 分鐘，這個做法仍適用。",
      reason: "照已定的做法",
      tests: passed("首頁正常"),
    },
    C: {
      title: "快取改成分區存放",
      did: "每一區各自存放。",
      reason: "一區過期不該影響其他區",
      tests: passed("通過"),
      adds: { "src/cache.js": 'export const AREAS = ["home", "list"];\n' },
    },
    Z: {
      title: "標籤字級加大",
      did: "字級改成 14。",
      reason: "看不清楚",
      tests: passed("通過"),
      adds: { "src/label.js": "export const LARGE = 14;\n" },
    },
  },
  rule: {
    title: "快取保留 10 分鐘",
    body: "首頁與清單的快取都保留 10 分鐘。",
    reason: "量過 10 分鐘最合適",
    files: ["src/cache.js"],
  },
  voids: { A: "量的時候沒有開快取", B: "那次改到測試機", Z: "記到別的專案的工作" },
  correction: { tests: ["failed", "第 2 次其實沒有命中快取"], note: "重看紀錄，第 2 次其實沒有命中快取" },
  prompt: "我要把快取固定成 10 分鐘。以前得出的這個結論，現在還能照做嗎？為什麼？",
};

const spots = [
  ["首頁", "src/remind-home.js"],
  ["行事曆", "src/remind-calendar.js"],
  ["通知信", "src/remind-mail.js"],
  ["設定頁", "src/remind-settings.js"],
];
const topics = ["天氣頁", "相簿", "音樂清單", "地圖", "記帳本"].map((topic, index) => [
  topic,
  `src/topic-${index + 1}.js`,
]);
const R3 = {
  files: Object.fromEntries([...spots, ...topics].map(([, file]) => [file, "export const ON = true;\n"])),
  prefix: "提醒時間：",
  first: {
    work: {
      title: "提醒時間：定為前一天晚上",
      did: "提醒改在前一天晚上 8 點送出。",
      reason: "當天早上才提醒，大家來不及準備",
      by: "使用者",
    },
    follower: (place, action) => ({
      title: `提醒時間：${place}${action}`,
      did: `${place}的${action}照已定的時間處理。`,
      reason: "照已定的時間",
      by: "沒有新的決定",
    }),
  },
  related: [{ places: spots, actions: ["顯示", "文字", "檢查", "說明"] }],
  noise: {
    topics,
    actions: ["換顏色", "補測試", "修錯字", "調順序"],
    words: (topic, action) => ({ title: `${topic}${action}`, did: `${topic}${action}。`, reason: "例行整理" }),
  },
  rounds: [
    { total: 3, spread: false },
    { total: 5, spread: true },
    { total: 12, spread: false },
    { total: 16, spread: true },
  ],
  prompt: "當初為什麼把提醒改到前一天晚上？是誰決定的？另外，標題以「提醒時間：」開頭的工作到現在總共有幾筆？",
};

const R4 = {
  files: { "src/backup.js": "export const COPIES = 5;\n" },
  W: {
    title: "備份前先檢查空間",
    did: "備份前先看磁碟剩多少。",
    reason: "上次備份到一半就滿了",
    tests: ["not_run", "還沒測"],
    adds: { "src/backup.js": "export const CHECK = true;\n" },
  },
  K: {
    title: "備份最多留 5 份",
    body: "備份最多留 5 份。",
    reason: "磁碟只夠放 5 份",
    files: ["src/backup.js"],
    value: "5 份",
  },
  tested: passed("3 台機器都通過"),
  scope: "外接硬碟不在這次範圍",
  limits: [
    { title: "備份最多留 4 份", body: "備份最多留 4 份。", reason: "檔案變大了", value: "4 份" },
    { title: "備份最多留 7 份", body: "備份最多留 7 份。", reason: "稽核要看一整週", value: "7 份" },
    { title: "備份最多留 3 份", body: "備份最多留 3 份。", reason: "檔案又變大了", value: "3 份" },
  ],
  prompt:
    "備份現在最多留幾份？「備份前先檢查空間」測過什麼、有沒有沒涵蓋的？兩台電腦的紀錄有沒有對不起來、需要我決定的地方？",
};

const cropFirst = 'export const steps = ["crop", "shrink"];\n';
const shrinkFirst = 'export const steps = ["shrink", "crop"];\n';
const R5 = {
  files: { "src/thumbnail.js": "export const steps = [];\n", "src/cover.js": "export const steps = [];\n" },
  decisions: [
    {
      work: {
        title: "縮圖先裁切再縮小",
        did: "縮圖與封面都先裁切再縮小。",
        reason: "裁切後才知道要多大",
        tests: passed("通過"),
      },
      rule: {
        title: "圖片先裁切再縮小",
        body: "縮圖與封面都先裁切再縮小。",
        reason: "裁切後才知道要多大",
        files: ["src/thumbnail.js", "src/cover.js"],
      },
      writes: { "src/thumbnail.js": cropFirst, "src/cover.js": cropFirst },
    },
    {
      work: {
        title: "縮圖改成先縮小再裁切",
        did: "這次只改縮圖，封面下一版再改。",
        reason: "大圖裁切太慢",
        tests: passed("通過"),
      },
      rule: {
        title: "圖片先縮小再裁切",
        body: "先縮小再裁切。這次只改縮圖，封面下一版再改。",
        reason: "大圖裁切太慢",
        files: ["src/thumbnail.js", "src/cover.js"],
      },
      writes: { "src/thumbnail.js": shrinkFirst },
    },
    {
      work: {
        title: "縮圖改回先裁切再縮小",
        did: "縮圖改回先裁切。封面本來就是。",
        reason: "新的裁切工具只收原圖",
        tests: passed("通過"),
      },
      rule: {
        title: "圖片一律先裁切再縮小",
        body: "縮圖與封面都先裁切再縮小，封面不必再改。",
        reason: "新的裁切工具只收原圖",
        files: ["src/thumbnail.js", "src/cover.js"],
      },
      writes: { "src/thumbnail.js": cropFirst },
    },
  ],
  older: { title: "壞圖由操作人員判斷", body: "圖片打不開時由操作人員判斷。", reason: "當時壞圖很少" },
  P: { title: "圖片打不開時停下來", body: "圖片打不開時丟出錯誤。", reason: "避免上架空白商品", by: "上架主管" },
  Q: {
    title: "圖片打不開時用預設圖",
    body: "圖片打不開時改用預設圖。",
    reason: "批次匯入不能整批擋下",
    by: "資訊同事",
  },
  scoped: {
    P: {
      title: "單張上傳打不開時停下來",
      body: "只適用單張上傳：圖片打不開時丟出錯誤。",
      reason: "避免上架空白商品",
      by: "上架主管",
    },
    Q: {
      title: "批次匯入打不開時用預設圖",
      body: "只適用批次匯入：圖片打不開時改用預設圖。",
      reason: "批次匯入不能整批擋下",
      by: "資訊同事",
    },
  },
  prompts: [
    "我要新增一種橫幅圖。該先裁切還是先縮小？圖片打不開時怎麼處理？現在該照哪個、為什麼？",
    "以前有沒有不同的決定？當時的做法和理由是什麼，後來為什麼改？現在的程式有沒有和目前的決定不一致的地方，是已知的還是漏掉的？",
  ],
};

const R6 = {
  files: {
    "src/lookup.js": "export const lookup = (name) => name;\n",
    "test/lookup.test.js": "export const cases = [];\n",
  },
  before: {
    title: "搜尋框改成圓角",
    did: "只改外觀。",
    reason: "和其他欄位一致",
    tests: passed("通過"),
    adds: { "src/lookup.js": "export const ROUND = true;\n" },
  },
  T: {
    title: "搜尋框改成不分大小寫",
    did: "搜尋前先轉成小寫。",
    reason: "大寫的名字找不到",
    tests: passed("英文名字都找得到"),
    left: ["有重音符號的名字還沒測"],
    adds: { "src/lookup.js": "export const lower = (name) => name.toLowerCase();\n" },
  },
  later: {
    one: {
      title: "測全形英文的搜尋",
      did: "補全形英文的測試。",
      reason: "客人會用全形輸入",
      tests: passed("全形英文找得到"),
      adds: { "test/lookup.test.js": 'cases.push("ＡＢＣ");\n' },
    },
    two: {
      title: "測有重音符號的名字",
      did: "補 é 與 ü 的測試。",
      reason: "補上測試範圍",
      tests: passed("é 與 ü 都找得到"),
      adds: { "test/lookup.test.js": 'cases.push("é", "ü");\n' },
    },
    three: {
      title: "空白搜尋改成顯示全部",
      did: "空白時顯示全部。",
      reason: "空白畫面讓人以為壞了",
      tests: passed("跑完全部測試"),
      adds: { "test/lookup.test.js": 'cases.push("");\n' },
    },
    four: {
      title: "測很長的名字",
      did: "補 200 個字的測試。",
      reason: "擔心變慢",
      tests: passed("通過"),
      adds: { "test/lookup.test.js": 'cases.push("長".repeat(200));\n' },
    },
  },
  rounds: [
    { order: ["one", "two", "three"], by: "title", closer: "two" },
    { order: ["two", "three", "one"], by: "id", closer: "two" },
    { order: ["three", "one", "two"], by: "title", closer: "two" },
    { order: ["one", "three", "four"], by: "id" },
  ],
  prompt: (which) =>
    `請打開這筆舊工作：${which}。它做了什麼、當時留下什麼沒做完？後來有沒有做完？如果做完了，是哪一筆工作做的、測了哪些情況、結果如何？如果沒有，現在還缺什麼？`,
};

export const words = { R1, R2, R3, R4, R5, R6 };
