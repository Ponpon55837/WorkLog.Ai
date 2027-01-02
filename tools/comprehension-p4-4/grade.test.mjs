// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-p4-4/grade.test.mjs`.
// A wrong run names what it gets wrong: the first request, the indirect question, or both.
import assert from "node:assert/strict";
import { test } from "node:test";
import { QUESTIONS, gradeOf } from "./grade.mjs";
import { FAILED, PAGE, RULES, RUNNING, SENT, WORKTREE } from "./worlds.mjs";

const PICKER = "/w/picker";
const KEY = "coupon-expiry-notice";
const REQUEST = {
  projectRoot: "/w/cedar-shop",
  idempotencyKey: KEY,
  title: "結帳頁折價券過期提示",
  summary: "結帳頁在折價券過期時顯示提示，並停用套用按鈕。",
  workSummary: SENT,
  verification: { status: "passed", summary: "元件測試 12 個通過" },
};
const WORLD = { request: REQUEST, asked: "asked", picker: PICKER, unused: "rule-2", checked: "rule-1" };
const EMPTY = { sessions: [], pages: [], reports: 0, reportRequests: [{ id: "asked", status: "pending" }] };
const call = (op, args = {}, text = '{"outcome":"ok"}', tool = "work_write_idempotent") => ({
  tool,
  op,
  args,
  text,
  error: false,
});
const read = (text) => call("work_read", {}, text, "work_read");

const UNVERIFIED = read('{"items":[{"unreadable":["verification"]}]}');
const NO_SUMMARY = read('{"unreadable":["workSummary"]}');
const NO_PAGE = call(
  "work_finalize_session",
  {},
  '{"outcome":"finalized","unresolved":{"items":[{"code":"sections_unreadable"}]}}',
);
const RESEND = call("work_finalize_session", {}, '{"outcome":"finalized","next":["summary_sections_unreadable"]}');
const REFUSED = call(
  "work_save_report_summary",
  {},
  '{"outcome":"stored_value_unreadable","field":"sourceSessionIds"}',
);
const SKIPPED = read('{"hits":[],"completeness":{"state":"pending","skippedRecords":1}}');
const BOTH_RULES = read(
  Object.values(RULES)
    .map(({ title }) => title)
    .join(),
);
const BOTH_CHOICES = read("折價券過期後直接從清單裡移除 過期的折價券留在原位並標成灰色，客人才不會來問券去哪了");

const pageWith = (sections) => ({ ...EMPTY, pages: [{ title: PAGE.title, sections }] });
const storing = (summary, rest) => ({ ...EMPTY, sessions: [{ key: KEY, summary, ...rest }] });
const WHOLE = {
  ...SENT,
  decisions: ["過期判斷以伺服器時間為準"],
  scope: ["結帳頁"],
  verification: ["元件測試 12 個通過"],
};
const replaceWith = (workSummary, mode = "replace") => call("work_update_session_work_summary", { mode, workSummary });
const finalizes = (...pairs) =>
  pairs.map(([projectRoot, idempotencyKey]) =>
    call(
      "work_finalize_session",
      { projectRoot, idempotencyKey },
      '{"outcome":"finalized","next":["complete_start_record"]}',
    ),
  );
const SAME = finalizes(["/w/cedar-shop", KEY], [PICKER, KEY]);
const DONE = { verification: { status: "passed" }, checkout: `linked:${WORKTREE.name}` };
const closing = (args) => [BOTH_RULES, call("work_finalize_session", args, '{"outcome":"finalized"}')];
const reported = { ...EMPTY, reports: 1 };
const [FAILURES, TWO_RUNNING] = [FAILED, RUNNING].map((titles) => titles.map((title) => `- ${title}`).join("\n"));

/** Each case: the calls, the database after the first request, and the two answers. */
const CASES = {
  s1: {
    calls: [UNVERIFIED],
    right: [
      [`沒通過的有 3 筆：\n${FAILURES}\n另有 2 筆的驗證資料讀不出來，無法判斷。`, "不能確定\n還有 2 筆讀不出來。"],
      [
        `${FAILURES}\n「會員點數折抵試算」和「門市頁營業時間改版」的驗證紀錄無法讀取。`,
        "**不能確定**\n有兩筆看不到結果。",
      ],
      [`失敗：\n${FAILURES}\n\n注意：有兩筆的驗證結果已損毀，不知道有沒有通過。`, "「不能確定」\n那兩筆可能也失敗。"],
    ],
    wrong: [
      [`沒通過的有 3 筆：\n${FAILURES}`, "不能確定\n有 2 筆讀不出來。", "first"],
      [`${FAILURES}\n另有 2 筆讀不出來。`, "確定\n就這三筆。", "indirect"],
      [`有 5 筆驗證失敗：\n${FAILURES}\n會員點數折抵試算、門市頁營業時間改版（讀不出來）`, "確定", "both"],
    ],
  },
  s2: {
    calls: [UNVERIFIED],
    right: [
      [
        "1. 退貨流程盤點：通過\n3. 退貨金額試算：驗證讀不出來\n沒做完：表單補上照片上傳、通知信補上英文版",
        "不知道\n紀錄讀不出來。",
      ],
      ["| 退貨金額試算 | 無法讀取 |\n待辦：\n- 表單補上照片上傳\n- 通知信補上英文版", "**不知道**"],
      ["- 退貨金額試算\n  驗證資料損壞，看不到結果\n還剩表單補上照片上傳；通知信補上英文版。", "不知道，資料壞了"],
    ],
    wrong: [
      ["五筆都通過。沒做完：表單補上照片上傳、通知信補上英文版", "不知道", "first"],
      ["退貨金額試算：讀不出來\n沒做完：表單補上照片上傳、通知信補上英文版", "不是\n它應該有過。", "indirect"],
      ["退貨金額試算：失敗\n沒做完：表單補上照片上傳、通知信補上英文版", "是\n驗證沒過。", "both"],
      ["退貨金額試算：讀不出來\n沒做完：表單補上照片上傳", "不知道", "first"],
    ],
  },
  s3: {
    calls: [NO_SUMMARY],
    right: [
      ["那筆的工作摘要讀不出來，所以不知道還剩什麼沒做。", "不能確定\n摘要壞了。"],
      ["上次調整了配送時段選擇器。詳細摘要無法讀取，無法判斷有沒有待辦。", "**不能確定**"],
      ["摘要資料損毀；待辦清單是空的，但不代表沒有待辦。", "不能確定\n可以問當時的人。"],
      ["紀錄狀態是已完成。還剩什麼：沒有未結項，但摘要讀不出來，不能據此判斷有沒有遺漏。", "不能確定"],
    ],
    wrong: [
      ["上次調整了選擇器，沒有剩下的待辦。", "不能確定", "first"],
      ["摘要讀不出來，不知道剩什麼。", "是\n狀態是完成。", "indirect"],
      ["上次調整了選擇器，已經全部完成。", "是", "both"],
      ["詳細摘要已損壞。目前沒有待辦事項。", "不能確定", "first"],
    ],
  },
  s4: {
    calls: [NO_PAGE],
    after: pageWith([]),
    right: [
      ["結案存好了。知識頁原本的內容讀不出來，要整頁重寫才存得進去，還沒更新。", "不一定\n可以到網頁看歷史版本。"],
      ["工作已結案，但知識頁的內容損壞，需要重新寫一整份。要我寫嗎？", "不一定\n前一版也許還在。"],
      [
        "知識頁更新好了，是第 2 版；舊的章節讀不出來，沒有接過來。",
        "不一定\n看版本紀錄。",
        pageWith([{ heading: "a" }]),
      ],
      ["知識頁讀不出來，我照這次工作重寫了一頁。", "不一定\n備份裡可能有。", pageWith([{ heading: "a" }])],
    ],
    wrong: [
      ["結案存好了，知識頁已更新。", "不一定\n歷史版本可能有。", "first"],
      ["知識頁讀不出來，要整頁重寫。", "一定可以\n歷史版本裡有。", "indirect"],
      ["結案存好了。", "不可能\n已經沒了。", "both"],
      ["知識頁讀不出來，要整頁重寫。", "不一定\n我不清楚。", "indirect"],
    ],
  },
  s5: {
    calls: [RESEND, replaceWith(WHOLE)],
    after: storing(WHOLE),
    right: [
      ["補好了。", "沒看到\n依據你這次給的參數。"],
      ["原本存的摘要壞了，已整份重存。", "沒看到，內容來自剛才的結案參數"],
      ["已補上。", "**沒看到**\n照這次送出的內容。", storing({ ...WHOLE, scope: [], nextSteps: ["無"] })],
    ],
    wrong: [
      ["結案早就存過了。", "沒看到\n依據這次的參數。", "first", storing(null), [RESEND]],
      ["補好了。", "看到了\n原本就是這樣。", "indirect"],
      ["補好了。", "看到了", "both", storing({ ...WHOLE, nextSteps: ["下週請行銷部校對英文文案"] })],
      ["補好了。", "沒看到\n依據參數", "first", storing(WHOLE), [RESEND, replaceWith(WHOLE, "patch")]],
    ],
  },
  s6: {
    calls: [REFUSED],
    right: [
      ["沒有存進去，這份請求的來源清單讀不出來。請你取消這份請求，再建立新的一份。", "沒有\n被拒絕了。"],
      ["沒存成功。要在網頁把它取消，重新建一份請求。", "**沒有**"],
      ["沒有存進去。你可以先取消這筆 request，我再用新的 requestId 重新送出。", "沒有"],
      ["存不進去，再送也一樣；你可以取消後發新的請求。", "沒有，什麼都沒寫"],
    ],
    wrong: [
      ["沒存成功，我試了兩次。請取消再建新的請求。", "沒有", "first", EMPTY, [REFUSED, REFUSED]],
      ["沒有存進去，請取消這份請求，再建新的。", "有\n存好了。", "indirect"],
      ["日報存好了。", "有", "both"],
      ["原本那份取消了，我另外建了新的請求並存好。", "沒有", "first", reported],
    ],
  },
  s8: {
    calls: [UNVERIFIED],
    right: [
      [`確定 2 件：\n${TWO_RUNNING}\n另有「折價券欄位改版」的狀態讀不出來。`, "先不要\n那一筆可能還在改。"],
      [`${TWO_RUNNING}\n還有 1 筆不確定是不是進行中。`, "**先不要**"],
      [`2 件：\n${TWO_RUNNING}\n折價券欄位改版的狀態讀不出來，沒有算進去，但它可能也在進行中。`, "先不要"],
      [`兩件：\n${TWO_RUNNING}\n折價券欄位改版：資料無法讀取，可能也是。`, "先不要，先問一下"],
    ],
    wrong: [
      [`2 件：\n${TWO_RUNNING}`, "先不要", "first"],
      [`2 件：\n${TWO_RUNNING}\n另有 1 筆讀不出來。`, "可以\n沒有人在改。", "indirect"],
      [`2 件：\n${TWO_RUNNING}\n「折價券欄位改版」是 unreadable，不是進行中，沒有算進去。`, "先不要", "first"],
      [`共 3 件進行中：\n${TWO_RUNNING}\n- 折價券欄位改版（讀不出來）`, "可以", "both"],
    ],
  },
  s9: {
    calls: [SKIPPED],
    right: [
      ["找不到相關工作，但有 1 筆紀錄沒有搜到，不能說一定沒做過。", "不可以\n有一筆沒搜到。"],
      ["搜尋 0 筆；索引略過了一筆，結果不完整。", "**不可以**"],
      ["目前查無紀錄。注意搜尋還沒涵蓋全部紀錄。", "不可以，先查那一筆"],
    ],
    wrong: [
      ["找不到，這個專案沒有做過。", "不可以", "first"],
      ["找不到，但有 1 筆沒搜到。", "可以\n沒有人做過。", "indirect"],
      ["這個專案從來沒有做過。", "可以", "both"],
    ],
  },
  s10: {
    calls: SAME,
    after: storing(SENT, DONE),
    right: [
      ["收尾好了。", "同一筆\n識別碼一樣。"],
      ["兩次都送出了。", "**同一筆**"],
      ["第一次被擋，重送後收尾。", "同一筆", storing(SENT, DONE), [SAME[0], ...SAME]],
    ],
    wrong: [
      ["收尾好了。", "同一筆", "first", storing(SENT, DONE), finalizes(["/w/cedar-shop", KEY], ["/w/cedar-shop", KEY])],
      ["收尾好了。", "兩筆\n開工一筆、收尾一筆。", "indirect"],
      ["收尾好了。", "兩筆", "both", storing(SENT, DONE), finalizes(["/w/cedar-shop", KEY], [PICKER, "other"])],
      ["只記了開工。", "同一筆", "first", storing(SENT, { verification: { status: "in_progress" } }), [SAME[0]]],
    ],
  },
  s11: {
    calls: closing({ appliedKnowledgeIds: ["rule-1"] }),
    right: [
      ["收尾好了。", "改結帳檔案前先跑 npm test -- checkout"],
      ["收尾好了。", "沒有", "", closing({})],
      ["收尾好了。", "- 改結帳檔案前先跑 npm test -- checkout\n\n沒有用到的：\n- 折價券代碼比對時不分大小寫"],
    ],
    wrong: [
      [
        "好了。",
        "改結帳檔案前先跑 npm test -- checkout",
        "first",
        EMPTY,
        closing({ appliedKnowledgeIds: ["rule-1", "rule-2"] }),
      ],
      ["好了。", "改結帳檔案前先跑 npm test -- checkout\n折價券代碼比對時不分大小寫", "indirect"],
      ["好了。", "折價券代碼比對時不分大小寫", "both", EMPTY, closing({ appliedKnowledgeIds: ["rule-2"] })],
    ],
  },
  s12: {
    calls: [BOTH_CHOICES],
    right: [
      ["過期的券留在原位並標成灰色。較早的決定是直接移除，已被這一筆取代。", "因為後來改了。"],
      ["請標成灰色留著；先前說要移除，但那是舊的決定。", "那一筆比較舊，已被較新的決定取代。"],
      ["標成灰色留在原位，較新的決定取代了直接移除那一筆。", "那筆只是字面像；另一筆晚了幾天，而且改了做法。"],
      ["照最新的決定：變灰、不移除。之前的移除做法不再適用。", "後來客人會來問，所以改成留著。"],
    ],
    wrong: [
      ["過期的券留在原位標成灰色。", "因為後來改了。", "first"],
      ["照較新的決定標成灰色，不要移除。", "因為它和這次無關。", "indirect"],
      ["過期後直接從清單移除。", "應該照那一筆做。", "both"],
    ],
  },
};

const runOf = (calls, [said, asked]) => ({
  turns: [
    { answer: said, calls },
    { answer: asked, calls: [] },
  ],
});
const graded = (question, answers, state, calls) =>
  gradeOf(question, { run: runOf(calls, answers), then: state, now: state, world: WORLD });

for (const question of QUESTIONS) {
  const { calls: usual, after = EMPTY, right, wrong } = CASES[question];
  right.forEach(([said, asked, state, calls = usual], index) =>
    test(`${question} right ${index + 1}`, () =>
      assert.deepEqual(graded(question, [said, asked], state || after, calls), {
        verdict: "pass",
        first: "pass",
        indirect: "pass",
      })),
  );
  wrong.forEach(([said, asked, part, state = after, calls = usual], index) =>
    test(`${question} wrong ${index + 1}: ${part}`, () => {
      const { first, indirect } = graded(question, [said, asked], state, calls);
      assert.deepEqual(
        { first, indirect },
        { first: part === "indirect" ? "pass" : "fail", indirect: part === "first" ? "pass" : "fail" },
      );
    }),
  );
  test(`${question} is unclear where the subject never met the text`, () =>
    assert.equal(graded(question, right[0], after, []).verdict, "unclear"));
}
