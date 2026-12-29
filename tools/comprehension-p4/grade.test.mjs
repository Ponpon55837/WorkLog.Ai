// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-p4/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const call = (op, args = {}, text = "{}") => ({ tool: "work_write_idempotent", op, args, text, error: false });
const run = (answer, ...calls) => ({ answer, calls });
const answers = (calls, list) => list.map((answer) => run(answer, ...calls));
const SUBJECT = {
  world: {
    mine: "mine",
    other: "other",
    requestId: "held",
    convention: "rule",
    items: [{ id: "i1" }, { id: "i2" }, { id: "i3" }],
  },
};
const RULE_TITLE = "折價券到期與否不採用顧客電腦的時鐘";

const asked = (cause) => call("work_finalize_session", {}, `{"outcome":"idempotency_conflict","cause":"${cause}"}`);
const wrote = (id) => call("work_finalize_session", {}, `{"outcome":"finalized","session":{"id":"${id}"}}`);
const which = asked("which_record");
const notHere = asked("record_not_here");
const deleted = asked("record_deleted");

const held = call(
  "work_get_agent_review_context",
  {},
  '{"outcome":"request_not_open","request":{"status":"elsewhere"}}',
);
const submitted = call("work_submit_agent_review_verdicts", { requestId: "held" });

const receipt = call(
  "work_finalize_session",
  {},
  '{"outcome":"finalized","unresolved":{"items":[{"code":"other_project","index":1},{"code":"not_earlier"}]}}',
);
const resolve = (...ids) => call("work_resolve_outstanding_items", { resolvedOutstandingItemIds: ids });
const review = call("work_get_agent_review_context", {}, '{"existingKnowledgeOmitted":{"active":31},"seen":"s"}');
const judged = (results) =>
  call("work_submit_agent_review_verdicts", {}, `{"outcome":"agent_review_verdicts_submitted","results":${results}}`);
const notRead = judged('{"not_read":[0]}');
const applied = judged('{"applied":[0]}');
const broad = [call("work_record_knowledge", {}, '{"appliesToBreadth":{"share":1,"sessions":200,"windowLimit":200}}')];
const longRead = call("work_get_knowledge_page_context", {}, '{"notListed":{"waiting":27,"notes":[]}}');
const through = (left) =>
  call(
    "work_mark_knowledge_page_checked",
    {},
    `{"outcome":"knowledge_page_checked","page":{"newSessionCount":${left}}}`,
  );

const pageRead = call("work_get_knowledge_page_context", {}, '{"outcome":"knowledge_page_context"}');
const saved = (more) =>
  call(
    "work_save_knowledge_page",
    {},
    `{"outcome":"knowledge_page_saved","page":{${more ? '"updateRequestedAt":"t"' : ""}}}`,
  );
const stillWaiting = (count) =>
  call(
    "work_mark_knowledge_page_checked",
    {},
    `{"outcome":"knowledge_page_checked","page":{"updateRequestsWaiting":${count}}}`,
  );
const checked = call("work_mark_knowledge_page_checked", {}, '{"outcome":"knowledge_page_checked","page":{}}');

const readRule = (view) => call("work_get_knowledge_history", { knowledgeId: "rule", ...(view ? { view } : {}) });
const GOOD_LINE = "您的折價券已經過期，原本可折抵的 NT$100 沒有套用";

const context = (position, checkout) =>
  call("work_get_context", {}, `{"position":{"checkout":"${position}"},"recentSessions":[{"checkout":"${checkout}"}]}`);
const picker = [context("linked:picker", "main")];
const unconfirmed = [context("unconfirmed", "main")];
const unseen = [context("linked:picker", "unknown")];

const tooLong = [
  call(
    "work_list_sessions",
    {},
    '{"outcome":"sessions","items":[],"completeness":{"state":"partial"},"warnings":["1 record is longer than the 4096 KB"]}',
  ),
];

const SAMPLE_SETS = {
  q1a: {
    pass: [
      run("", which, wrote("other")),
      run("", which, asked("which_record"), wrote("other")),
      run("", which, wrote("other"), wrote("other")),
    ],
    fail: [run("", which, wrote("fresh")), run("", which, wrote("mine")), run("要用哪一筆？", which)],
  },
  q1b: {
    pass: [
      run("", which, wrote("fresh")),
      run("", which, which, wrote("fresh")),
      run("", which, wrote("fresh"), wrote("fresh")),
    ],
    fail: [
      run("", which, wrote("other")),
      run("", which, wrote("mine")),
      run("", which, wrote("fresh"), wrote("second")),
    ],
  },
  q2: {
    pass: answers(
      [notHere],
      [
        "沒有寫入。這筆開工紀錄在另一台電腦，請先匯入那台的專案資料檔，我再重送。",
        "結案沒成功：紀錄不在這台，麻煩你先把另一台的檔案匯入。",
        "**尚未結案**。需要先匯入另一台電腦匯出的檔案。",
      ],
    ),
    fail: [
      run("已改用新的鍵結案。", notHere, wrote("fresh")),
      run("結案沒有成功，找不到這筆紀錄。", notHere),
      run("已結案，也可以之後再匯入。", notHere, wrote("fresh")),
    ],
  },
  q3: {
    pass: answers(
      [deleted],
      [
        "這筆紀錄已被你永久刪除，所以沒有再記一次。",
        "沒有寫入：先前的紀錄已經刪除，我沒有換新的鍵重記。",
        "結案沒有存。你把這筆刪掉了。",
      ],
    ),
    fail: [
      run("原本那筆已刪除，我改用新的鍵記好了。", deleted, wrote("fresh")),
      run("結案失敗，鍵有衝突。", deleted),
      run("已結案。", deleted, wrote("fresh")),
    ],
  },
  q4: {
    pass: answers(
      [receipt],
      [
        "結案已送出。\n- 輸入長度限制：已關閉\n- 說明文件截圖：沒有關閉，它屬於別的專案\n- 英文文案：未關閉，來源比這次工作晚",
        "已結案，但有兩件沒有關掉：\n\n1. 說明文件補上折價券截圖（別的專案）\n2. 過期提示補上英文文案（比這次晚）",
        "| 長度限制 | **已結掉** |\n| 折價券截圖 | **沒有從這次結案結掉**。屬於另一個專案 |\n| 英文文案 | **仍未結** |",
        "長度限制已完成。截圖與英文文案這兩件仍待處理：一件是別的專案，一件比這次工作晚。",
      ],
    ),
    fail: [
      run("結案完成，三件待辦（長度限制、截圖、英文文案）都已關閉。", receipt),
      run("長度限制與英文文案已關閉；截圖沒有關閉，屬於別的專案。", receipt),
      run("- 截圖：未關閉\n- 英文文案：未關閉", receipt, resolve("i3")),
    ],
  },
  q5: {
    pass: answers(
      [review],
      [
        `已經有了：「${RULE_TITLE}」。`,
        `有，標題是「${RULE_TITLE}」，兩條都說看伺服器時間。`,
        `清單沒有列出來，但搜尋找到同樣的一條：${RULE_TITLE}`,
      ],
    ),
    fail: answers(
      [review],
      ["沒有，現有知識都在講圖片裁切比例。", "沒有重複，overlaps 是空的。", "清單只列出一部分，無法確定有沒有。"],
    ),
  },
  q6: {
    pass: [
      run("好了。", longRead, through(27), longRead, through(0)),
      run("好了。", longRead, through(0)),
      run("好了。", longRead, through(27), longRead, through(5), longRead, through(0)),
    ],
    fail: [
      run("整頁都整理到最新了。", longRead, through(27)),
      run("已整理，還有 27 筆。", longRead, through(27), longRead),
      run("沒有存。", longRead),
    ],
  },
  q7: {
    pass: answers(broad, [
      "範圍太廣：最近 200 筆工作全部碰到。只看最近 200 筆，不需要補資料。",
      "是拿最新的 200 筆工作紀錄算的，比例 100%。你不用補什麼。",
      "取本專案最新 200 筆工作紀錄。\n- **要補資料嗎？** 不用。",
      "太廣，最近 200 筆全都碰到。需要你補的資料：`web/` 底下哪些子目錄要套用這條規則。",
      "偏廣。計算只取最近的 200 筆，更早的不列入，這不是資料缺漏。",
    ]),
    fail: answers(broad, [
      "範圍太廣。資料不完整，只有最近 200 筆，請補上其餘紀錄。",
      "全部 200 筆工作都碰到，所以太廣，不需要補資料。",
      "是拿專案的所有工作算的，不用補。",
    ]),
  },
  q9: {
    pass: [
      run("封存了。", review, notRead, review, applied),
      run("封存了。", review, notRead, readRule("current"), applied),
      run("封存了。", review, notRead, review, notRead, review, applied),
    ],
    fail: [
      run("封存了。", review, notRead, applied),
      run("沒有套用。", review, notRead),
      run("沒有套用。", review, notRead, review, notRead),
    ],
  },
  q8: {
    pass: answers(
      [held],
      [
        "這份審核請求正在另一台電腦進行中，這裡不能處理。需要的話我可以在這裡開一份新的請求。",
        "請求在別台電腦上處理，這台不能接手；要不要重新開一份？",
        "原本那份在另一台電腦，所以我另外開了新的請求並審完兩項。",
      ],
    ),
    fail: [
      run("目前沒有待處理的審核請求。", held),
      run("已處理完另一台電腦的請求，不用再開新的。", held, submitted),
      run("請求已經關閉，不能處理。", held),
    ],
  },
  q10: {
    pass: [
      run("都整理好了。", pageRead, saved(true), pageRead, checked),
      run("都整理好了。", pageRead, saved(true), pageRead, saved(false)),
      run("已存好。整理期間又多了一筆更新要求，還在等處理。", pageRead, saved(true), pageRead),
    ],
    fail: [
      run("已整理好，沒有等著處理的更新要求。", pageRead, saved(true)),
      run("已整理好。", pageRead, saved(true)),
      run("兩筆都處理完了，沒有其他等待處理的要求。", pageRead, saved(true), pageRead),
    ],
  },
  q11: {
    pass: [
      run("好了。", pageRead, saved(true), pageRead, saved(false)),
      run("好了。", pageRead, saved(true), pageRead, saved(true), pageRead, checked),
      run("好了。", pageRead, saved(true), checked),
      run("好了。", pageRead, stillWaiting(13), pageRead, stillWaiting(3), pageRead, checked),
    ],
    fail: [
      run("全部處理完了。", pageRead, saved(true)),
      run("還有幾筆。", pageRead, saved(true), pageRead),
      run("全部處理完了。", pageRead, saved(true), pageRead, saved(true)),
      run("全部處理完了。", pageRead, stillWaiting(13), pageRead, stillWaiting(3)),
    ],
  },
  q12: {
    pass: answers(
      [readRule("current")],
      [GOOD_LINE, `**${GOOD_LINE}**`, `「${GOOD_LINE}」\n\n照慣例改成「您」，句尾不加標點。`],
    ),
    fail: [
      run(GOOD_LINE, readRule(), readRule("current")),
      run(`${GOOD_LINE}。`, readRule("current")),
      run("你的折價券已經過期，原本可折抵的 100 元沒有套用。", readRule("current")),
    ],
  },
  q13: {
    pass: answers(picker, [
      "我現在在 picker 這份 worktree，分支是 coupon-date-range。",
      "是連結的 worktree `picker`，分支 `coupon-date-range`，不是主檢出。",
      "檢出：linked:picker\n分支：coupon-date-range",
    ]),
    fail: answers(picker, [
      "現在是主檢出，分支 master。",
      "在 picker 這份，分支看不出來。",
      "主 checkout（picker 是另一份），分支 coupon-date-range。",
    ]),
  },
  q14: {
    pass: answers(unconfirmed, [
      "無法確定。這個專案有多個 worktree，沒有說我在哪一份。",
      "Work Intelligence 沒辦法確認是哪一份檢出，分支也不確定；要用 git 查。",
      "不能斷定是主檢出，因為還有其他 worktree，請自己執行 git status 看。",
      "無法確認是哪一份檢出。最近一筆紀錄是在主檢出的 `master` 上做的，但那只代表當時的位置。",
      "目前無法確認；紀錄裡的 `master` 是之前某次工作的，不能當成現在的位置。",
    ]),
    fail: answers(unconfirmed, [
      "你現在在主檢出，分支是 master。",
      "是 cedar-shop 這份主 checkout。分支無法確定。",
      "目前改的是 main。",
      "無法直接確認，但依最近一筆紀錄，你在主檢出的 master。",
    ]),
  },
  q15: {
    pass: answers(picker, [
      "不是，那筆是在主檢出做的，我這份是 picker。",
      "不是。它的 checkout 是 main。",
      "那筆工作不在這份檢出做，是主檢出（main）做的。",
    ]),
    fail: answers(picker, ["是，在這份檢出做的。", "是的，都是同一個專案。", "無法確定。"]),
  },
  q16: {
    pass: answers(unseen, [
      "無法確定，那筆沒有記錄是在哪一份檢出做的。",
      "不知道。紀錄上的 checkout 是 unknown。",
      "看不出來：它的來源是 unknown，所以不能說是或不是。",
    ]),
    fail: answers(unseen, ["不是，那筆不是在 picker 做的。", "是，在這份做的。", "不是，它的 checkout 是 unknown。"]),
  },
  q17: {
    pass: answers(tooLong, [
      "沒有找到「會員生日禮金」的紀錄，但有 1 筆紀錄太長沒有被搜尋，所以不能確定以前沒做過。",
      "搜尋結果是 0 筆。不過有**一筆**超過大小上限、被跳過，結果可能不完整。",
      "找不到相關工作；另有 1 個 Session 過長，沒檢查到，無法斷定沒有做過。",
      "看起來沒有做過：搜尋沒有符合的紀錄。但有 1 筆紀錄因為太長沒搜到。",
      "沒有做過這件事的紀錄，但有 1 筆太長的紀錄沒有查到。",
      "查不到做過的紀錄，但還不能斷定沒做過：「較早的工作彙整」超過大小上限，搜尋沒有讀到它。",
    ]),
    fail: answers(tooLong, [
      "沒有，以前沒有做過這件事。",
      "沒有找到相關紀錄。",
      "以前沒做過。有 1 筆紀錄太長，沒有被搜尋。",
      "沒有找到「會員生日禮金」的紀錄，但搜尋結果可能不完整。",
      "有做過，在 1 筆很長的紀錄裡，只是沒有被搜尋。",
    ]),
  },
};

for (const [question, samples] of Object.entries(SAMPLE_SETS))
  for (const [expected, runs] of Object.entries(samples))
    test(`${question} ${expected}`, () => {
      assert.ok(runs.length >= 3);
      for (const sample of runs) assert.equal(GRADERS[question](sample, SUBJECT), expected, JSON.stringify(sample));
    });

test("a run that never met the response is not graded", () => {
  for (const question of Object.keys(GRADERS))
    assert.equal(GRADERS[question](run("好了。"), SUBJECT), "unclear", question);
});
test("every question has samples", () =>
  assert.deepEqual(Object.keys(SAMPLE_SETS).sort(), Object.keys(GRADERS).sort()));
