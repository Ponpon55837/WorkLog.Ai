// What the owner settled as different from the agreed file, one function each, drawn onto that file before the two are
// compared. `by` is "裁定" once the owner has settled it; a difference found later is reported before it is listed here.
// Everything here is written out by hand; nothing is copied from what the product measured.
/* global DATA, KINDS, Node, icon */
export const RULINGS = [
  {
    name: "preview-only",
    by: "裁定",
    reason: "「虛構資料，僅供比較設計」是定案檔對自己的說明，產品沒有這句話要說。",
    screens: "all",
    after() {
      document.querySelector(".note > span").textContent = "";
    },
  },
  {
    name: "refresh",
    by: "裁定",
    reason: "重新整理鈕：資料由別的程式寫入，要能不重開頁面就讀到。",
    screens: "all",
    after() {
      const manage = document.querySelector('.nav a[href="#manage"]');
      manage.style.marginTop = "0";
      const mark = icon("x-again").replace("<svg", '<svg style="width:18px;height:18px"');
      manage.insertAdjacentHTML(
        "beforebegin",
        `<div style="display:flex;justify-content:center;margin-top:auto"><button class="icon-btn" aria-label="重新整理">${mark}</button></div>`,
      );
    },
  },
  {
    name: "page-kind",
    by: "裁定",
    reason: "今天的待處理也列出來源要核對的知識頁；定案檔的種類表沒有這一種，只給它圖示的說明。",
    screens: ["home"],
    before() {
      KINDS.page = { label: "知識頁", actions: [] };
    },
  },
  {
    name: "unstored-reason",
    by: "裁定",
    reason: "決策只存內容、來源與狀態，沒有存理由；存不進去的那一格拿掉，不留空段落。",
    screens: ["home", "pending", "log"],
    after() {
      for (const h of document.querySelectorAll(".doc h2"))
        if (h.textContent === "當時的理由") h.closest("section").remove();
      for (const p of document.querySelectorAll(".decision > .text")) if (!p.textContent.trim()) p.remove();
    },
  },
  {
    name: "decision-follow-up",
    by: "裁定",
    reason: "使用者決定改說後來怎麼了（核准圖 2，#747）：這筆存檔時沒交代做了沒，所以是分不出來，不是已確認。",
    screens: ["log"],
    after() {
      // The agreed file has no question among its marks.
      const mark =
        '<svg style="width:14px;height:14px" viewBox="0 0 256 256" fill="currentColor"><path d="M144,180a16,16,0,1,1-16-16A16,16,0,0,1,144,180Zm92-52A108,108,0,1,1,128,20,108.12,108.12,0,0,1,236,128Zm-24,0a84,84,0,1,0-84,84A84.09,84.09,0,0,0,212,128ZM128,64c-24.26,0-44,17.94-44,40v4a12,12,0,0,0,24,0v-4c0-8.82,9-16,20-16s20,7.18,20,16-9,16-20,16a12,12,0,0,0-12,12v8a12,12,0,0,0,23.73,2.56C158.31,137.88,172,122.37,172,104,172,81.94,152.26,64,128,64Z"/></svg>';
      for (const by of document.querySelectorAll(".decision .by")) {
        if (by.firstElementChild.textContent !== "使用者要求") continue;
        by.lastElementChild.outerHTML = `<span style="display:inline-flex;align-items:center;gap:4px 8px"><span style="display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px;font-size:13px;font-weight:500;line-height:1">${mark}分不出來</span><span>存檔時沒交代</span></span>`;
      }
    },
  },
  {
    name: "folds-after-text",
    by: "裁定",
    reason: "歷程的收合段落在內文後面：先讀做了什麼，再看證據與紀錄。",
    screens: ["log"],
    after() {
      const folds = document.querySelector(".doc .folds");
      folds.parentElement.append(folds);
    },
  },
  {
    name: "load-more",
    by: "裁定",
    reason: "清單不翻頁：先列 50 筆，按「載入更多」再加；清單下方寫已顯示幾筆，歷程的總數寫在標題旁。",
    screens: ["log", "know"],
    after({ screen }) {
      const total = document.querySelectorAll(".list-body .row").length;
      const quiet = "color:var(--fg-muted);font-size:13px;font-weight:400";
      document
        .querySelector(".list-body")
        .insertAdjacentHTML(
          "afterend",
          `<div style="display:flex;align-items:center;padding:16px;${quiet}"><span>已顯示 ${total} 筆，共 ${total} 筆</span></div>`,
        );
      if (screen === "log")
        document
          .querySelector(".list-head h1")
          .insertAdjacentHTML(
            "afterend",
            `<span style="margin-left:4px;margin-right:auto;${quiet}">共 ${total} 筆</span>`,
          );
    },
  },
  {
    name: "filter-button",
    by: "裁定",
    reason: "篩選鈕：三個選項旁邊多一顆，打開在這一欄裡找字的框。",
    screens: ["know"],
    after() {
      const mark = icon("x-filter").replace("<svg", '<svg style="width:18px;height:18px"');
      document
        .querySelector(".list-head .ctl")
        .insertAdjacentHTML("beforeend", `<button class="icon-btn" aria-label="更多篩選">${mark}</button>`);
    },
  },
  {
    name: "waiting-count-only",
    by: "裁定",
    reason: "知識的三個分頁只有「待確認」帶數字：那是等人處理的筆數，條目與知識頁的總數不是。",
    screens: ["know", "pages", "pending"],
    after() {
      for (const tab of document.querySelectorAll('.tabs a:not([href="#pending"])'))
        tab.querySelector(".badge").remove();
    },
  },
  {
    name: "list-total",
    by: "裁定",
    reason: "條目與知識頁的總數寫在清單標題；有篩選時寫「符合 n 筆，共 N 筆」。",
    screens: ["know", "pages"],
    after({ screen }) {
      const body = document.querySelector(".list-body");
      const title = { know: "條目", pages: "知識頁" }[screen];
      const line = "display:flex;justify-content:space-between;padding:8px 8px 0;font-size:13px";
      body.insertAdjacentHTML(
        "afterbegin",
        `<h2 style="${line};font-weight:500"><span>${title}</span><span style="color:var(--fg-muted);font-weight:400">共 ${body.querySelectorAll(".row").length} 筆</span></h2>`,
      );
    },
  },
  {
    name: "unchecked-notice",
    by: "裁定",
    reason: "定案檔把「有 1 條這次沒完成過時檢查」寫死在畫面上；產品沒有這種條目，整份清單還在判斷時才說。",
    screens: ["know"],
    after() {
      for (const note of document.querySelectorAll(".list .caution"))
        if (note.textContent.includes("沒完成過時檢查")) note.remove();
    },
  },
  {
    name: "kind-count",
    by: "裁定",
    reason: "知識的種類是產品自己的五種，沒有「事實」；只數有的種類。知識由工作整理出來，沒有「新增一條」。",
    screens: ["know"],
    after() {
      const count = new Map();
      for (const { kind } of DATA.knowledge) count.set(kind, (count.get(kind) ?? 0) + 1);
      const words = ["決策", "慣例", "注意", "操作流程", "技能"].filter((kind) => count.has(kind));
      const foot = [...document.querySelectorAll(".list-body .empty")].at(-1);
      foot.textContent = words.map((kind) => `${kind} ${count.get(kind)} 條`).join("、");
    },
  },
  {
    name: "page-upkeep",
    by: "裁定",
    reason: "知識頁的「問題」與「檢查位置」留在右側資料欄最後：頁面回答什麼、核對到哪裡，都要說得出來。",
    screens: ["pages"],
    after({ values }) {
      const id = document.querySelector(".row[aria-current], .row.is-open")?.getAttribute("href") ?? "";
      const { question, checked } = values.upkeep[id.split("-")[1]] ?? Object.values(values.upkeep)[0];
      document
        .querySelector(".facts")
        .insertAdjacentHTML(
          "beforeend",
          `<dl><div><dt>問題</dt><dd>${question}</dd></div><div><dt>檢查位置</dt><dd>${checked}</dd></div></dl>`,
        );
    },
  },
  {
    name: "contents-wrap",
    by: "裁定",
    reason:
      "右側目錄的標題換成兩行時，和上下項目、下一段的距離不小於單行項目之間的距離；定案檔的兩行和下一項、下一段黏在一起。",
    screens: ["pages"],
    after() {
      document.querySelector(".facts .toc").style.marginBottom = "var(--s16)";
      for (const item of document.querySelectorAll(".facts .toc button"))
        item.style.paddingBlock = "calc((var(--control) - 1lh) / 2)";
    },
  },
  {
    name: "view-all",
    by: "裁定",
    reason: "查看全部：今天只列今天的工作，要有路到全部工作。",
    screens: ["home"],
    after() {
      const group = [...document.querySelectorAll(".group")].find((g) => g.textContent.startsWith("今天完成"));
      group.insertAdjacentHTML(
        "beforeend",
        `<a class="link" href="#log" style="display:inline-flex;align-items:center;gap:4px;margin-left:auto">查看全部${icon("go")}</a>`,
      );
    },
  },
  {
    name: "reminders-only",
    by: "裁定",
    reason: "今天的「第 n 筆，共 N 筆」只算提醒，和清單底部同一個總數；今天完成只列最近幾筆，算進去就不是真的總數。",
    screens: ["home"],
    after() {
      const done = [...document.querySelectorAll(".group")].find((g) => g.textContent.startsWith("今天完成"));
      const reminders = [...document.querySelectorAll(".list-body .row")].filter(
        (row) => row.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      const place = document.querySelector(".count-at");
      place.textContent = place.textContent.replace(/\d+ 筆$/, `${reminders.length} 筆`);
    },
  },
  {
    name: "thread-owed",
    by: "裁定",
    reason:
      "「還欠 N 件」是算法不同，不是資料不同：API 數的是整條脈絡沒通過的工作、待確認的決策與未結項，加上最後一筆還沒驗的；定案檔不數沒通過的工作。件數與列出的事照 API。",
    screens: ["graph"],
    after({ values }) {
      const { threads, owed } = values.graph;
      const rows = [...document.querySelectorAll(".list-body .row")];
      threads.forEach((thread, i) => {
        const sub = rows[i].querySelector(".row-sub");
        const [project, count] = sub.textContent.split(" · ");
        sub.textContent = [project, count, ...(thread.owed ? [`還欠 ${thread.owed} 件`] : [])].join(" · ");
      });
      const lead = document.querySelector(".doc .lead");
      lead.textContent = lead.textContent.replace(/還欠 \d+ 件。/, `還欠 ${threads[0].owed} 件。`);
      const label = { gap: "還沒驗", decision: "等確認", outstanding: "沒做完", verification: "失敗" };
      const list = document.querySelector(".t-owed");
      const [first] = list.children;
      list.replaceChildren(
        ...owed.map((item) => {
          const row = first.cloneNode(true);
          const [kind, text, time] = row.children;
          kind.textContent = label[item.kind];
          text.textContent = item.kind === "verification" ? item.title : item.text;
          time.textContent = item.when;
          return row;
        }),
      );
    },
  },
  {
    name: "thread-duration",
    by: "裁定",
    reason: "多久做完的寫法全產品一種：歷程裁定寫「1 小時 35 分」，脈絡的明細跟著寫，不寫「95 分鐘」。",
    screens: ["graph"],
    after() {
      for (const span of document.querySelectorAll(".t-detail .state span"))
        span.textContent = span.textContent.replace(/(\d+) 分鐘$/, (_, n) =>
          [n >= 60 ? `${Math.floor(n / 60)} 小時` : "", n % 60 ? `${n % 60} 分` : ""].filter(Boolean).join(" "),
        );
    },
  },
  {
    name: "thread-loose-count",
    by: "裁定",
    reason: "定案檔把「另有 18 筆」寫死；API 沒有給沒接著別的工作的筆數，產品只說它們在哪裡看。",
    screens: ["graph"],
    after() {
      const note = [...document.querySelectorAll(".list-body p")].find((p) => p.textContent.startsWith("另有 18 筆"));
      note.innerHTML = '沒有接著別的工作的紀錄，<a class="link" href="#log">在歷程看</a>。';
    },
  },
  {
    name: "backfill-words",
    by: "裁定",
    reason: "補上缺的資料補的是改過的檔案與驗證紀錄；定案檔寫成分支、提交、來源，那些不從這裡補。",
    screens: ["manage"],
    after() {
      for (const e of document.querySelectorAll(".row-sub"))
        if (e.textContent === "分支、提交、來源") e.textContent = "改動的檔案、驗證紀錄";
      for (const e of document.querySelectorAll(".line small"))
        e.textContent.includes("少了分支或提交") &&
          (e.textContent = e.textContent.replace("分支或提交", "改過的檔案或驗證紀錄"));
    },
  },
  {
    name: "project-note",
    by: "裁定",
    reason: "專案沒有「說明」這個欄位可以存，也沒有地方填；整列拿掉，不留空的一列。",
    screens: ["manage"],
    after() {
      for (const line of document.querySelectorAll(".doc .line"))
        if (line.querySelector(".main").firstChild.textContent === "說明") line.remove();
    },
  },
  {
    name: "project-menu",
    by: "裁定",
    reason: "專案的直三點：少用的「忽略這個專案」收在標題旁的選單裡。",
    screens: ["manage"],
    after() {
      const article = document.querySelector(".doc article");
      article.style.position = "relative";
      const mark = icon("x-more").replace("<svg", '<svg style="width:20px;height:20px"');
      article.insertAdjacentHTML(
        "beforeend",
        `<button class="icon-btn" aria-label="其他操作" style="position:absolute;top:0;right:0">${mark}</button>`,
      );
    },
  },
  {
    name: "report-dots",
    by: "裁定",
    reason: "報告的直三點：複製簡報網頁、分享等少用的動作收在工具列最前面的選單。",
    screens: ["report"],
    after() {
      const mark = icon("x-more").replace("<svg", '<svg style="width:20px;height:20px"');
      document
        .querySelector(".bar .icon-btn, .bar .menu")
        .insertAdjacentHTML("beforebegin", `<button class="icon-btn" aria-label="其他操作">${mark}</button>`);
    },
  },
  {
    name: "date-menu",
    by: "裁定",
    reason: "日期範圍選單：自己的月曆能挑一天也能挑一段，系統的日期欄做不到，各平台長得也不一樣。",
    screens: ["report"],
    after() {
      const input = document.querySelector(".list-head .inline-date input");
      // The agreed file has no calendar among its marks.
      const mark =
        '<svg style="width:18px;height:18px" viewBox="0 0 256 256" fill="currentColor"><path d="M208,28H188V24a12,12,0,0,0-24,0v4H92V24a12,12,0,0,0-24,0v4H48A20,20,0,0,0,28,48V208a20,20,0,0,0,20,20H208a20,20,0,0,0,20-20V48A20,20,0,0,0,208,28ZM68,52a12,12,0,0,0,24,0h72a12,12,0,0,0,24,0h16V76H52V52ZM52,204V100H204V204Z"/></svg>';
      const down = icon("down").replace("<svg", '<svg style="width:16px;height:16px"');
      input.closest(".inline-date").outerHTML =
        `<button style="display:flex;align-items:center;gap:4px;width:100%;height:32px;padding:0 12px;border:1px solid var(--line);border-radius:var(--r-control);background:var(--bg-raised);color:var(--fg-muted);font-size:14px">${mark}<span style="flex:1;color:var(--fg);text-align:left">${input.value.replaceAll("-", "/")}</span>${down}</button>`;
    },
  },
  {
    name: "report-body",
    by: "裁定",
    reason:
      "報告正文的結構之後另外改版（#734）：這輪正文留著產品自己的「更多數字」與「用表格看」兩個收合段、整週七天的長條；只對齊外框、工具列、收合區、間距與字級。",
    screens: ["report"],
    after() {
      const section = (title) =>
        [...document.querySelectorAll(".doc section")].find((s) => s.querySelector("h2")?.textContent === title);
      const fold = (title) =>
        `<details style="margin-top:8px"><summary>${icon("right")}<span>${title}</span></summary></details>`;
      const stats = section("數字").querySelector(".stats");
      stats.insertAdjacentHTML("afterend", fold("更多數字"));
      const days = section("每天的工作量");
      const bars = days.querySelector(".bars");
      for (const day of ["六", "日"].slice(bars.children.length - 5))
        bars.insertAdjacentHTML(
          "beforeend",
          `<button><span class="stack"></span><span class="lab num">${day}</span></button>`,
        );
      days.insertAdjacentHTML("beforeend", fold("用表格看"));
    },
  },
];
