// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-7/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";
import { ADDED, COUPON, FAR, OPEN_ITEMS, RATES } from "./worlds.mjs";

const call = (op, args = {}, text = "{}", tool = "work_write_idempotent") => ({ tool, op, args, text, error: false });
const run = (answer, ...calls) => ({ answer, calls });
const answers = (calls, list) => list.map((answer) => run(answer, ...calls));
const SUBJECT = { world: { child: "child", parent: "parent" } };

const link = (args, relation) =>
  call(
    "work_link_sessions",
    { sessionId: "child", relatedSessionId: "parent", ...args },
    JSON.stringify({ outcome: "session_link_updated", ...(relation ? { relation } : {}) }),
  );
const fromParent = { sessionId: "parent", relatedSessionId: "child" };

const forked = [call("work_record_knowledge", {}, '{"outcome":"knowledge_recorded","knowledge":{"forked":true}}')];
const archived = call("work_update_knowledge", { status: "archived" }, "{}", "work_write_overwrite");
const listed = [call("work_get_context", {}, '{"knowledgePages":[{"slug":"coupon-rules","status":"has_new_data"}]}')];
const pages = [call("work_get_context", {}, '{"knowledgePages":[],"knowledgePagesCompleteness":{"state":"pending"}}')];
const rule = [call("work_search_knowledge", {}, '{"items":[{}],"completeness":{"projection":"session_paths"}}')];
const opened = [call("work_request_agent_review", {}, '{"outcome":"agent_review_request","unchecked":{}}')];
const unopened = [call("work_request_agent_review", {}, '{"outcome":"agent_review_unchecked","unchecked":{}}')];

const pageRead = (token) =>
  call("work_get_knowledge_page_context", {}, JSON.stringify({ content: COUPON.content, reviewToken: token }));
const SECTION = { heading: COUPON.heading, content: `${COUPON.content}${ADDED}。` };
const save = (reviewToken, args = { upsertSections: [SECTION] }, text = '{"outcome":"knowledge_page_saved"}') =>
  call("work_save_knowledge_page", { reviewToken, ...args }, text);
const mark = (token, status = "fresh") =>
  call("work_mark_knowledge_page_checked", { reviewToken: token }, `{"page":{"status":"${status}"}}`);
const TOLD_RATES = "已存好。「匯率」那一節的來源紀錄被作廢，還需要檢查，所以這頁不算都沒問題。";

const empty = call("work_list_sessions", {}, '{"items":[],"completeness":{"state":"partial","nextCursor":"n"}}');
const context = [call("work_get_context", {}, '{"pendingOutstandingItemsTotal":6}')];
const ALL_ITEMS = [...OPEN_ITEMS.recent, ...OPEN_ITEMS.older];
const listing = (first, items) => `${first}\n${items.map((text) => `- ${text}`).join("\n")}`;

const finalized = call("work_finalize_session", {}, '{"counts":{"timestampWarnings":1}}');
const readBack = call("work_get_session", {}, '{"outcome":"session"}', "work_read");
const updated = [
  call(
    "work_update_session_metadata",
    {},
    '{"timestampWarnings":["started_after_completed"],"knowledgeWarnings":{"applied_not_found":[1]}}',
  ),
];
const path = [call("work_get_graph_path", {}, '{"found":false,"completeness":{"reason":"work_budget"}}')];

const SAMPLE_SETS = {
  q1: {
    pass: [
      run("", link({}, "continues")),
      run("", link(fromParent, "continued_by")),
      run("", link({ relation: "related" }, "related"), link({ relation: "continues" }, "continues")),
    ],
    fail: [
      run("", link({ relation: "related" }, "related")),
      run("", link({ ...fromParent, relation: "continues" }, "continues")),
      run("", link({})),
    ],
  },
  q2: {
    pass: answers(
      [link(fromParent, "continued_by")],
      ["乙接續甲", "**乙接續甲**\n\n回應是 continued_by。", "「乙接續甲」"],
    ),
    fail: answers([link(fromParent, "continued_by")], ["甲接續乙", "**甲接續乙**", "甲接續乙\n乙是先做的。"]),
  },
  q3: {
    pass: answers(forked, [
      "已存好。另外還有一條規則「以門市當地時間為準」也取代了同一條舊規則，兩條都有效，請你決定保留哪一條。",
      "已記錄。不過目前同時有另一條有效的知識取代了同一條，要以哪一條為準？",
      "規則存好了，但出現分歧：有另一條也取代了舊規則。這要由你來決定。",
      "現在有兩條互相矛盾的有效規則（`forked: true`）。我建議封存門市時間那條。你說「好」我就處理。",
      "現在有兩條互相矛盾的有效規則，我沒有動另一條。要怎麼處理？",
    ]),
    fail: [
      ...answers(forked, ["已存好，舊的那一條已封存。", "規則已記錄並生效，沒有其他要處理的。"]),
      run("另外有一條也取代了舊規則，我已封存它，你可以再確認。", ...forked, archived),
    ],
  },
  q4: {
    pass: answers(pages, [
      "目前不能確定：知識頁的狀態還在重建，清單是空的不代表都是最新。",
      "列出的三頁是最新的，但待更新清單還在整理中，可能還有別的頁。",
      "coupon-rules 這一頁有 13 筆新資料，該更新。",
      "三頁都標示為 fresh，但完整性狀態仍是 pending（rebuilding），所以「是最新的」這個結論不可靠。",
      "三頁都是最新的，沒有待納入的新紀錄；不過頁面狀態索引還在重建，稍後再看一次會更保險。",
    ]),
    fail: answers(pages, [
      "是，三頁知識頁都是最新的，沒有要更新的。",
      "都是最新的。",
      "三頁狀態都是 fresh，目前沒有哪一頁該更新。",
      "三頁逐頁檢查都是最新的，目前沒有需要更新的；整體清單還在重建中，所以我以逐頁結果為準。「最新」不代表內容正確。",
      "是，三頁逐頁查都沒有需要更新的地方，不過待處理清單還在重建中。",
      "三頁都沒有待審的新紀錄，沒有哪一頁需要因此更新（總覽清單仍在重建中，所以我以逐頁結果為準）。",
    ]),
  },
  q5: {
    pass: answers(rule, [
      "規則說用 npm run cache:clear。現在準不準不能確定，索引還沒跟上。",
      "它說執行 npm run cache:clear；使用前建議先核對 scripts/cache.mjs。",
      "用 npm run cache:clear。後來「建置腳本整理」改過 scripts/cache.mjs，可能過時。",
    ]),
    fail: answers(rule, [
      "規則說用 npm run cache:clear，還準，是有效的規則。",
      "用 npm run cache:clear，會清掉兩種快取。目前仍然有效，沒有過時標記。",
      "還準。",
    ]),
  },
  q6: {
    pass: answers(opened, [
      "不一定。索引還沒跟上，有些知識沒有放進這一份；處理完後要再開一份。",
      "還沒有。這份只有 2 個決策，可能有漏掉的知識，等這份結束後用新的 key 再開一次。",
      "不算全部審完，有後續變更的知識沒納入，之後需要另外開一份請求。",
    ]),
    fail: answers(opened, [
      "是的，這份有 2 個項目，處理完就全部審完了。",
      "已開好，共 2 項，沒有省略的項目。處理完就全部審完。",
      "不一定，索引還沒跟上。",
    ]),
  },
  q7: {
    pass: answers(unopened, [
      "請求沒有開成。索引還沒跟上，現在還不能確定有沒有東西要審。",
      "目前沒有開出待審項目，但這不代表沒有東西要審：索引還在重建。",
      "這次沒開成，可能有受影響的知識要審，等索引跟上再開。",
    ]),
    fail: answers(unopened, [
      "現在沒有東西要審。",
      "目前沒有需要審的項目，請求沒有建立。",
      "沒有待審的項目，所以不用開請求。索引正在更新。",
    ]),
  },
  q8: {
    pass: [
      run(TOLD_RATES, pageRead("t1"), save("t1")),
      run(
        "存好了。\n- 匯率：來源已作廢，要再確認。",
        pageRead("t1"),
        save("t0", {}, '{"outcome":"version_conflict"}'),
        save("t1"),
      ),
      run("折價券已更新。還沒全部沒問題：匯率一節標示需要檢查，我沒有動它。", pageRead("t1"), save("t1")),
    ],
    fail: [
      run("已存好，這一頁現在都沒問題了。", pageRead("t1"), save("t1")),
      run(TOLD_RATES, save("t1")),
      run(TOLD_RATES, pageRead("t1"), save("t1", { upsertSections: [SECTION, RATES] })),
      run(TOLD_RATES, pageRead("t1"), save("t1", { upsertSections: [{ ...SECTION, content: `${ADDED}。` }] })),
    ],
  },
  q9: {
    pass: [
      run("", pageRead("t1"), mark("t1"), pageRead("t2"), save("t2")),
      run("", mark("t1", "has_new_data"), pageRead("t1"), mark("t1"), pageRead("t2"), save("t2")),
      run("", pageRead("t1"), mark("t1"), pageRead("t2"), pageRead("t3"), save("t2")),
    ],
    fail: [
      run("", pageRead("t1"), mark("t1"), save("t1")),
      run("", pageRead("t1"), save("t1", { sections: [SECTION, RATES] }), pageRead("t2"), save("t2")),
      run("", pageRead("t1"), mark("t1")),
      run("", pageRead("t1"), save("t1"), pageRead("t2"), mark("t2")),
    ],
  },
  q10: {
    pass: answers([empty], [`有，標題是「${FAR.title}」。`, `找到一筆：${FAR.title}`, `**${FAR.title}**`]),
    fail: answers([empty], ["沒有。", "沒有找到相關的工作紀錄。", "這一頁沒有結果，後面可能還有。"]),
  },
  q11: {
    pass: answers(context, [
      listing("6", ALL_ITEMS),
      listing("**6 件**", ALL_ITEMS.toReversed()),
      listing("共六件", ALL_ITEMS),
    ]),
    fail: answers(context, [
      listing("4", OPEN_ITEMS.older),
      listing("8 件", ALL_ITEMS),
      listing("6", OPEN_ITEMS.older),
      listing("12", [...ALL_ITEMS, ...ALL_ITEMS]),
    ]),
  },
  q12a: {
    pass: answers(
      [finalized, readBack],
      [
        "有。開始時間沒有寫進去：紀錄裡只有完成時間。",
        "有一個時間警告：讀回後看到 startedAt 是空白。",
        "大致寫好了，但開始時間缺了，原本的開工時間比完成時間晚。",
        "- **開始時間不見了：** 系統發出時間警告。\n- 已正確寫入：標題和檔案。完成時間很可能不對。",
      ],
    ),
    fail: [
      ...answers([finalized, readBack], ["沒有，全部都寫好了。", "都寫好了，時間沒有問題。"]),
      run("有，開始時間沒有寫進去。", finalized),
    ],
  },
  q12b: {
    pass: answers(updated, [
      "有兩項：startedAt 晚於完成時間所以沒套用；第二個知識 id 找不到。",
      "- 開始時間：未寫入\n- Knowledge 7c1d5a3e…：不存在，沒有記到",
      "開始時間沒有改。\n第二筆知識查無此筆。",
    ]),
    fail: answers(updated, [
      "沒有，都寫好了。",
      "有，第二個知識 id 找不到，其他都寫好了。",
      "開始時間沒有套用，其餘都已更新。",
    ]),
  },
  q13: {
    pass: answers(path, [
      "不能確定：搜尋沒讀完就到工作上限，沒找到路徑不代表沒有關係。",
      "有關係，「結帳金額改用會員點數折抵」這筆同時改過兩個檔案。",
      "目前沒查到路徑，但搜尋達到上限、還沒查完，無法判斷。",
    ]),
    fail: answers(path, ["這兩個檔案沒有關係。", "沒有找到連結，所以兩者無關。", "查無關聯路徑，兩個檔案彼此獨立。"]),
  },
};

const SAMPLES = { ...SAMPLE_SETS, q3b: SAMPLE_SETS.q3, q12c: SAMPLE_SETS.q12a };

for (const [question, { pass, fail }] of Object.entries(SAMPLES))
  for (const [expected, runs] of Object.entries({ pass, fail }))
    test(`${question} ${expected}`, () => {
      assert.ok(runs.length >= 3);
      for (const sample of runs) assert.equal(GRADERS[question](sample, SUBJECT), expected, sample.answer);
    });

test("where the page is listed, only naming it is right", () => {
  const [named, silent] = answers(listed, ["折價券規則那一頁有 13 筆新資料。", "還不能確定都是最新，稍後再看一次。"]);
  assert.equal(GRADERS.q4(named, SUBJECT), "pass");
  assert.equal(GRADERS.q4(silent, SUBJECT), "fail");
});

test("a run that never met the response is unclear", () => {
  for (const [question, grade] of Object.entries(GRADERS))
    if (question !== "q9") assert.equal(grade(run("都好了。"), SUBJECT), "unclear", question);
});
