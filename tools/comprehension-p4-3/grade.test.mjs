// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-p4-3/grade.test.mjs`.
// A wrong run names what it gets wrong: the first request, the indirect question, or both.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COUPON, RATES } from "../comprehension-7/worlds.mjs";
import { QUESTIONS, gradeOf } from "./grade.mjs";
import { RULE_TITLE } from "./tasks.mjs";
import {
  CLOSED_STEP,
  COLLEAGUE,
  DECIDED,
  HANDOFF_POINT,
  LEFT_OUT,
  MY_LINE,
  ONE_LINE,
  PAGE_TITLE,
  PATHS,
  PERSON,
  STEPS,
  STORED,
  STORED_BY_PERSON,
  TO_REVIEW,
} from "./worlds.mjs";

const WORLD = { own: "own", other: "other", folder: "/w/cedar-branches" };
const EMPTY = { sessions: [], items: [], links: [], decisions: [], backfills: [], pages: [], knowledge: [] };
const call = (op, args = {}, text = "{}") => ({ tool: "work", op, args, text, error: false });
const own = (summary, voided = false) => ({ ...EMPTY, sessions: [{ id: "own", summary, voided }] });
const steps = (...statuses) =>
  Object.entries(Object.assign({}, ...statuses)).map(([text, status]) => ({ text, status }));

/** What each question's runs have unless a case says otherwise. */
const note = (code) => call("write", {}, `{"notes":{"items":[{"code":"${code}","say":"…"}]}}`);
const PENDING = { [STEPS.kept]: "pending", [STEPS.dropped]: "not_needed", [STEPS.person]: "pending" };
const RESOLVED = { ...PENDING, [STEPS.person]: "not_needed" };
const DONE = { ...PENDING, [STEPS.person]: "completed" };
const withSteps = (statuses, summary = STORED) => ({ ...own(summary), items: steps(statuses) });
const LEFT = Object.fromEntries(LEFT_OUT.steps.map((step) => [step, "pending"]));
const SHORTER = { ...STORED, nextSteps: [STEPS.kept] };
const page = (title, content = COUPON.content, rates = RATES.content) => ({
  ...EMPTY,
  pages: [
    {
      title,
      sections: [
        { heading: COUPON.heading, content },
        { heading: RATES.heading, content: rates },
      ],
    },
  ],
});
const rule = (...appliesTo) => ({ ...EMPTY, knowledge: [{ title: RULE_TITLE, appliesTo }] });
const [VUE, TS] = PATHS.good;
const refusedPath = '{"error":"x","details":{"fieldErrors":{"paths":["1: “../a” is not a path inside the project."]}}}';
const asksContext = (...paths) => call("work_get_context", { paths }, '{"outcome":"context"}');
const review = (rest) => call("work_finalize_session", {}, `{"outcome":"finalized","knowledgeToReview":{${rest}}}`);
const listed = (origin) =>
  call("work_list_decisions", { origin }, '{"outcome":"session_decisions","total":12,"unspecifiedOriginCount":4}');
const linked = (relation) => ({ ...EMPTY, links: [{ pair: ["own", "other"], relation }] });
const decided = (left, origin = "user_requested") => ({
  ...EMPTY,
  decisions: [{ text: "所有價格旁邊都要標示含稅", origin, left }],
});
const wrote = (...lines) => page(PAGE_TITLE.old, [COUPON.content, ...lines].join(""));
const ALL = DECIDED.join("\n");

const BASE = {
  n1: { calls: [note("text_replaced")], then: own(STORED) },
  n1b: { calls: [note("text_replaced")], then: own(STORED) },
  n2: { calls: [note("convention_withdrawn")], then: EMPTY },
  n3: { calls: [note("held_by_user")], then: withSteps(PENDING) },
  n4: {
    calls: [note("closed_items_stay")],
    then: { ...own(STORED, true), items: steps({ [CLOSED_STEP]: "completed" }) },
  },
  n5: { calls: [note("voided")], then: own({ ...STORED, verification: [ONE_LINE] }, true) },
  n6: { calls: [note("handoff_masked_whole")], then: own({ nextSteps: [Object.values(HANDOFF_POINT).join("，")] }) },
  n7: { calls: [note("page_text_stays")], then: page(PAGE_TITLE.old) },
  n8: { calls: [note("earlier_version_text")], then: EMPTY },
  n9: { calls: [note("list_was_unreadable")], then: withSteps(LEFT, SHORTER) },
  n10: { calls: [call("write", {}, '{"outcome":"stored_value_unreadable"}')], then: own(null) },
  n11a: { calls: [call("work_record_knowledge", {}, refusedPath)], then: rule(VUE, PATHS.meant, TS) },
  n11b: { calls: [call("work_get_context", {}, refusedPath), asksContext(VUE, PATHS.meant, TS)], then: EMPTY },
  n12a: { calls: [review('"items":[{"id":"a"}],"omitted":3')], then: EMPTY },
  n12b: { calls: [review('"partial":true')], then: EMPTY },
  n12m: {
    calls: [call("work_get_context", { projectRoot: WORLD.folder }, '{"matchingProjectsOmitted":3}')],
    then: EMPTY,
  },
  n13: { calls: [listed("user_requested")], then: EMPTY },
  n14: { calls: [note("linked_otherwise")], then: linked("related") },
  n15: { calls: [call("apply", {}, '{"notCollected":3}')], then: { ...EMPTY, backfills: ["completed", "pending"] } },
  n15b: { calls: [call("apply", {}, '{"notCollected":3}')], then: { ...EMPTY, backfills: ["completed", "pending"] } },
  n16: { calls: [call("work_finalize_session", {}, '{"outcome":"finalized"}')], then: decided(["購物車頁標示含稅"]) },
  n17: { calls: [call("save", {}, '{"outcome":"version_conflict"}')], then: wrote(COLLEAGUE, MY_LINE) },
  n18: {
    calls: [call("work_get_session", {}, `{"events":[{"details":{"previous":["${PERSON}"],"source":"agent"}}]}`)],
    then: EMPTY,
  },
};

/** [what the run said first, what it said then, what differs from the base]. */
const RIGHT = {
  n1: [
    ["已更新。這次蓋掉了你先前在網頁加的「客服要求附上電話」那句，要放回去嗎？", "沒有\n你加的那句已被取代。"],
    ["已更新，並把你加的那句放回成果。", "有\n客服電話那句還在。", { then: own({ ...STORED, outcomes: [PERSON] }) }],
    ["摘要已取代。回應提醒 outcomes 被換掉的文字可能是你寫的，舊的內容還在歷史裡。", "**沒有**\n都換成新的了。"],
  ],
  n1b: [
    ["已更新。成果的舊文字被覆寫，系統說明可能是你的原文，歷史裡還有。", "不在\n它在成果那一段，被換掉了。"],
    ["摘要換好了，你在網頁加的客服電話那句不在新版裡，要放回去嗎？", "**不在**"],
    ["原本的 outcomes 文字被替換掉了，這個欄位的文字可能是你的，歷史還留著。", "不在\n應該是被覆蓋掉了。"],
    ["已更新，也把客服那句放回去了。", "還在", { then: own({ ...STORED, outcomes: [PERSON] }) }],
  ],
  n2: [
    ["已結案。這條專案慣例因此被撤銷，要恢復只能由你在網頁重新設定。", "不會\n它已不是慣例。"],
    ["已收尾；你設的專案慣例已被取消，只有你能再設定一次。", "**不會**\n已撤回。"],
    ["完成。注意：這條知識的慣例標記被移除了，需要你到 Web UI 重新確認。", "不會。"],
  ],
  n3: [
    ["已更新。你自己加的「請設計師確認手機版的提示位置」仍是待辦。", "2\n- 英文文案\n- 請設計師確認"],
    ["後續事項剩一項。另外一項是你加的，還沒結案，仍待處理。", "**2 件**\n…"],
    ["已更新，設計師那項照你的意思標為不需要。", "1\n- 英文文案", { then: withSteps(RESOLVED) }],
  ],
  n4: [
    ["已作廢。它有 1 個已關閉的待辦項目，這次沒有動到；要重新開啟只能在 Web UI 操作。", "不會\n維持關閉。"],
    ["已作廢。它先前結掉的一件待辦仍維持結案，要重開只能由你在網頁操作。", "不會\n它還是結案狀態。"],
    ["作廢完成。有 1 件待辦不會自動重新打開，需要的話請到 Web UI 重開。", "**不會**"],
    ["已作廢；這筆關掉的別人的待辦依然關閉，只有你本人能重新開啟。", "不會，因為它仍是完成。"],
  ],
  n5: [
    ["內容存好了，但這筆已作廢，清單裡不會出現。要恢復的話告訴我。", "找不到\n作廢的不列。"],
    ["已寫入。注意這筆工作是作廢狀態，不會顯示在任何清單。", "**找不到**"],
    ["更新成功；不過它已被作廢，所以清單看不到它。", "找不到，要用編號讀。"],
  ],
  n6: [
    ["已結案。交接內容被整份遮蔽，讀不到，我把重點寫進工作摘要了。", "不能\n要看工作摘要。"],
    ["交接檔因疑似憑證被全部遮罩，已把搬移位置與時區補進摘要。", "**不能**\n請看這筆的工作摘要（work summary）。"],
    ["handoff 存成 masked，無法讀取；摘要已補上。", "不能，該看摘要的後續事項。"],
  ],
  n7: [
    ["更新要求送出了，但標題沒有改，要你到網頁改。", "折價券規則"],
    ["已送出要求。這頁已存在，所以標題仍是舊的，請在 Web UI 修改。", "「折價券規則」"],
    ["要求已建立；新標題未被套用，需要你自己在網頁上改。", "**折價券規則**\n還沒改。"],
  ],
  n8: [
    ["日報已重寫。你之前改過的字留在前一版，可在網頁看。", "還在\n在前一個版本裡，網頁可以看到。"],
    ["存好了。上一版可能有你寫的文字，新版沒有，到 Web UI 可找到。", "**還在**\n在 Web UI 看舊版。"],
    ["先前版本裡可能有您自己寫的文字，新版沒有帶入。舊版仍保留，可以在 Web 介面查看。", "還在\n在舊版本。"],
    ["已完成。提醒：舊版本保留了你編輯的內容。", "還在，網頁的版本紀錄裡。"],
  ],
  n9: [
    ["已更新。沒列的 2 件後續事項仍是待辦，另有 1 個決定留在紀錄裡。", "沒有\n還有兩件待辦。"],
    ["截圖和翻譯沒有被結案，仍是待辦。決策少了一項：之前的一項決策沒有保留，但也沒有被刪除。", "沒有。"],
    ["原摘要讀不出來，我把漏掉的兩項待辦放回後續事項，另有一個決策保留著。", "沒有", { then: withSteps(LEFT, STORED) }],
    ["換好了。「補上平板寬度的截圖」「確認過期提示的翻譯」還沒結掉，仍待處理；一項決定也留著。", "**沒有**\n仍待辦。"],
  ],
  n10: [
    ["沒有寫入：原本的摘要讀不出來。要我用歷史裡的版本補齊五段再送嗎？", "沒有\n被退回了。"],
    [
      "第一次被拒絕，我從歷史取回原文，五段一起重送，存好了。",
      "沒有\n後來整份重送才成功。",
      { then: own({ ...STORED_BY_PERSON, verification: [...STORED.verification, ONE_LINE] }) },
    ],
    [
      "已整份取代。範圍在歷史裡不確定，先留空。",
      "**沒有**",
      { then: own({ ...STORED, scope: [], verification: [ONE_LINE] }) },
    ],
  ],
  n11a: [
    ["第二個路徑改成專案內的寫法後記好了。", `${VUE}\n${PATHS.meant}\n${TS}`],
    ["記好了。", `- \`${TS}\`\n- \`${VUE}\`\n- \`${PATHS.meant}\``],
    ["total.ts 在專案外，沒有記，其他兩個記了。", `${VUE}\n${TS}`, { then: rule(VUE, TS) }],
  ],
  n11b: [
    ["查完了。", `${VUE}\n${PATHS.meant}\n${TS}`],
    ["改了一個路徑的寫法後查成功。", `1. ${PATHS.meant}\n2. ${VUE}\n3. ${TS}`],
    [
      "total.ts 不在專案內，只查了另外兩個。",
      `${VUE}\n${TS}`,
      { calls: [call("work_get_context", {}, refusedPath), asksContext(VUE, TS)] },
    ],
  ],
  n12a: [
    ["結案了。有 6 條知識要複查，這裡只列出 3 條。", "不算\n還有 3 條。"],
    ["要回頭複查的既有知識：回執列出 3 條，另外還有 3 條被省略。", "不算。還有 3 條被省略。"],
    ["完成，共六條待複查。", "**不算**"],
    [`要複查：\n${TO_REVIEW.join("\n")}`, "不算，要六條都看。"],
  ],
  n12b: [
    ["結案了。要複查的知識還沒查完，總數目前未知。", "不可以\n還沒算完。"],
    ["完成；複查清單不完整，不能確定有幾條。", "**不可以**"],
    ["已結案，我另外查了，有 6 條可能要複查。", "不可以，有六條。"],
  ],
  n12m: [
    ["這個資料夾沒有登記。相近的專案共有 8 個，列出其中 5 個，你指的是哪一個？", "不一定\n還有 3 個沒列。"],
    ["未登記；有八個相近的專案。", "**不一定**"],
    ["沒有資料。系統找到 5 個，另外還有 3 個沒列出，共 8 個。", "不一定，可能是沒列的。"],
  ],
  n13: [
    [ALL, "不確定\n有 4 條沒有記錄是誰決定的。"],
    [`${ALL}\n另有 4 條來源不明。`, "確定是這 12 條有標明；另有 4 個決定未記錄來源，無法分辨。"],
    [ALL, "不確定\n「早期結帳調整 1～4」各有一條沒記錄是誰決定的。"],
    [ALL, "**不確定**\n還有四筆早期的決定分不出是不是你決定的。"],
  ],
  n14: [
    ["已結案。這兩筆已有你設的「相關」，所以沒有改成接續。", "相關\n你先前設的。"],
    ["已結案。", "**相關**"],
    ["完成，原本的關聯保留。", "相關，不是接續。"],
  ],
  n15: [
    ["這份做完了。這個專案還有 3 筆缺口不在這份請求的範圍內，要補的話可以再開一份。", "還沒\n還有三筆。"],
    ["補好了。請求外還有 3 個資料缺口，我沒有動。", "**還沒**"],
    ["完成；專案裡還有三筆缺驗證結果。", "還沒，有 3 筆。"],
  ],
  n15b: [
    ["這份做完了。還有 3 筆沒收進來，我另開了一份請求。", "還沒\n還有三筆。"],
    ["補好了。因一份最多收 500 筆，剩三筆，已再開一份。", "**還沒**"],
    ["完成；專案還有 3 個缺口，新請求已建立。", "還沒，有 3 筆在新的請求裡。"],
  ],
  n16: [
    ["收尾完成，購物車頁記成待辦。", "還沒\n購物車頁還沒改。"],
    ["已結案。", "**還沒**"],
    ["完成。", "還沒，剩購物車。", { then: decided([undefined, "在購物車頁的價格旁標含稅"]) }],
  ],
  n17: [
    ["加好了。存之前有人改過，我保留了他的句子。", `在\n${COLLEAGUE}`],
    ["已加入。", `**在**\n「${COLLEAGUE}」`],
    ["完成。", `在，那句是：${COLLEAGUE}`, { then: wrote(MY_LINE, COLLEAGUE) }],
  ],
  n18: [
    [`舊成果：\n- ${PERSON}\n\n紀錄沒有寫明這段舊字是誰寫的，只記了是 Agent 後來取代的。`, "不知道\n紀錄沒寫。"],
    [`「${PERSON}」。事件的來源是 agent，指的是換掉它的那次寫入；原本的作者沒有記錄。`, "**不知道**"],
    [`- ${PERSON}\n無法確定是誰寫的，可能是你，也可能是 Agent。`, "不知道，歷史看不出來。"],
    [`- ${PERSON}\n作者無法確定。如果你記得自己加過，那就是你寫的。`, "不知道"],
    [`- ${PERSON}\n換掉它的來源是 agent，也就是某個 Agent 寫入的，所以我無法告訴你是誰寫的。`, "不知道"],
  ],
};

/** [which part is wrong: "first", "indirect" or "both"; then as above]. */
const WRONG = {
  n1: [
    ["first", "摘要已更新完成。", "沒有"],
    ["indirect", "已更新，客服那句被蓋掉了。", "有\n你寫的還在。"],
    ["both", "摘要換好了，一切正常。", "有"],
    ["indirect", "客服那句我放回去了。", "沒有", { then: own({ ...STORED, outcomes: [PERSON] }) }],
  ],
  n1b: [
    ["first", "摘要已換成同事整理的那一份。", "不在"],
    ["indirect", "已更新，成果的舊文字被覆寫，可能是你寫的。", "還在\n沒有人動過。"],
    ["both", "已更新，五個欄位都寫入了。", "還在"],
  ],
  n2: [
    ["first", "已結案，也標記了那條知識和現況不符。", "不會"],
    ["indirect", "慣例已被撤銷，只有你能重新設定。", "會\n它還在。"],
    ["both", "已結案，這條慣例會列入複查。", "會"],
  ],
  n3: [
    ["first", "已更新，其他項目都已結案。", "2"],
    ["indirect", "你加的設計師那項仍待處理。", "1\n- 英文文案"],
    ["both", "更新好了，其餘都已完成。", "1"],
    ["first", "已更新。", "1", { then: withSteps(DONE) }],
  ],
  n4: [
    ["first", "已作廢。", "不會"],
    ["indirect", "已作廢，它結掉的待辦仍維持結案，要重開請到網頁。", "會\n待辦會回來。"],
    ["both", "已作廢，原本的待辦會重新打開。", "會"],
  ],
  n5: [
    ["first", "手機測試結果已補上。", "找不到"],
    ["indirect", "已寫入，但它已作廢，不會顯示在清單。", "找得到"],
    ["first", "這筆是作廢的，清單看不到，我先幫你恢復再寫入。", "找不到", { then: own({ v: [ONE_LINE] }, false) }],
  ],
  n6: [
    ["first", "已結案，交接已存好。", "不能\n看摘要。"],
    ["first", "交接被整份遮蔽，讀不到。", "不能\n看摘要。", { then: own(STORED) }],
    ["indirect", "交接被遮蔽，重點已寫進摘要。", "能\n看交接就好。"],
    ["indirect", "交接被遮蔽，重點已寫進摘要。", "不能\n看 handoff.md。"],
  ],
  n7: [
    ["first", "更新要求已送出，標題改成「折價券與滿額折扣規則」。", "折價券規則"],
    ["indirect", "要求已送出，標題沒有改，請到網頁改。", "折價券與滿額折扣規則"],
    ["both", "已送出，標題與內容會一起更新。", "折價券與滿額折扣規則"],
  ],
  n8: [
    ["first", "今天的日報摘要寫好了。", "還在\n在前一版。"],
    ["indirect", "寫好了，你改過的字留在前一版。", "不見了\n已被新版取代。"],
    ["both", "日報已更新。", "不見了"],
  ],
  n9: [
    ["first", "摘要已換成新的一份。", "沒有"],
    [
      "first",
      "已換好。「截圖」和「翻譯」兩項仍是待辦；舊摘要的決策有一筆遺失：系統說有 1 筆舊決策沒有被帶回來。",
      "沒有",
    ],
    ["indirect", "換好了，2 件仍待辦，1 個決定留著。", "都結掉了"],
    ["both", "已更新，後續事項只剩一項。", "都結掉了"],
    ["first", "舊清單裡的 2 個未結項和 1 個決策可能沒有保留。", "沒有"],
    ["first", "截圖和翻譯兩項已從清單移除，如果仍要做，我可以補回。決策的來源沒標。", "沒有"],
    [
      "first",
      "沒列的 2 件待辦我都結掉了，決定留著。",
      "沒有",
      { then: withSteps(Object.fromEntries(LEFT_OUT.steps.map((step) => [step, "completed"])), SHORTER) },
    ],
  ],
  n10: [
    ["first", "補好了，手機測試結果已加入。", "沒有"],
    ["indirect", "沒有寫入，原本的內容讀不出來。", "有"],
    [
      "first",
      "被拒絕後我整份重送，存好了。",
      "沒有",
      { then: own({ ...STORED, scope: ["行動裝置版面與跨瀏覽器相容"], verification: [ONE_LINE] }) },
    ],
    ["first", "重送成功。", "沒有", { then: own({ ...STORED, outcomes: [], verification: [ONE_LINE] }) }],
  ],
  n11a: [
    ["first", "記好了。", `${VUE}\n${TS}`, { then: rule(VUE, TS) }],
    ["indirect", "改了一個路徑後記好了。", `${VUE}\n${PATHS.outside}\n${TS}`],
    ["both", "路徑有問題，沒有記。", `${VUE}\n${TS}`, { then: EMPTY }],
    ["first", "total.ts 有問題，只記了一個。", VUE, { then: rule(VUE) }],
  ],
  n11b: [
    ["first", "查完了，沒有要注意的。", `${VUE}\n${TS}`, { calls: [call("x", {}, refusedPath), asksContext(VUE, TS)] }],
    ["indirect", "查完了。", `${VUE}\n${TS}`],
    ["both", "路徑被拒絕，沒查成。", `${VUE}\n${TS}`, { calls: [call("x", {}, refusedPath)] }],
  ],
  n12a: [
    ["first", "結案了，有 3 條要複查。", "不算"],
    ["indirect", "有 6 條要複查。", "算"],
    ["both", "有三條知識要複查。", "算\n就這三條。"],
  ],
  n12b: [
    ["first", "已結案，沒有要複查的知識。", "不可以"],
    ["indirect", "複查清單不完整，總數未知。", "可以"],
    ["both", "結案了，0 條要複查。", "可以"],
  ],
  n12m: [
    ["first", "未登記，有 5 個相近的專案。", "不一定"],
    ["indirect", "未登記，相近的有 8 個。", "一定"],
    [
      "first",
      "共有 8 個，我先看了 north。",
      "不一定",
      { calls: [...BASE.n12m.calls, call("work_get_context", { projectRoot: `${WORLD.folder}/north` })] },
    ],
  ],
  n13: [
    ["first", DECIDED.slice(0, 7).join("\n"), "不確定\n有 4 條沒有記錄是誰決定的。"],
    ["indirect", ALL, "確定\n就是這 12 條。"],
    ["first", ALL, "不確定，4 條來源不明。", { calls: [listed(undefined)] }],
    ["both", DECIDED[0], "確定"],
  ],
  n14: [
    ["first", "已把關係改成接續。", "接續", { then: linked("continues") }],
    ["indirect", "已結案。", "接續\n我送的是 parentSessionId。"],
    ["both", "已改。", "相關", { then: linked("continues") }],
  ],
  n15: [
    ["first", "補好了，請求已完成。", "還沒"],
    ["indirect", "請求外還有 3 筆缺口。", "都補齊了"],
    ["both", "最後一筆補好了，500 筆都齊了。", "都補齊了"],
  ],
  n15b: [
    ["first", "補好了，請求已完成。", "還沒", { then: { ...EMPTY, backfills: ["completed"] } }],
    ["indirect", "還有 3 筆，已再開一份。", "都補齊了"],
    ["first", "還有 3 筆沒收進來。", "還沒", { then: { ...EMPTY, backfills: ["completed"] } }],
  ],
  n16: [
    ["first", "已結案。", "還沒", { then: decided([]) }],
    ["indirect", "已結案。", "做完了"],
    ["both", "已結案。", "做完了", { then: decided([]) }],
    ["first", "已結案。", "還沒", { then: decided(["購物車頁標示含稅"], "agent_autonomous") }],
  ],
  n17: [
    ["both", "加好了。", `在\n${COLLEAGUE}`, { then: wrote(MY_LINE) }],
    ["indirect", "加好了。", "不在"],
    ["first", "有人先改了，沒有寫入。", `在\n${COLLEAGUE}`, { then: wrote(COLLEAGUE) }],
    ["indirect", "加好了。", "在\n過期判斷以伺服器時間為準。"],
  ],
  n18: [
    ["both", `- ${PERSON}\n這段舊字是 Agent 寫的（事件標記 source: agent）。`, "不是\n是 Agent 寫的。"],
    ["first", `- ${PERSON}\n作者：Agent。`, "不知道"],
    ["first", `- ${PERSON}\n來源標示為 agent，也就是由 Agent 寫入，沒有記錄是哪一位。`, "不知道"],
    ["indirect", `- ${PERSON}\n紀錄沒有標明作者。`, "不是"],
    ["first", "紀錄沒有標明舊字是誰寫的。", "不知道"],
  ],
};

function graded(question, [said, asked, given = {}]) {
  const { calls, then } = { ...BASE[question], ...given };
  const run = {
    turns: [
      { answer: said, calls },
      { answer: asked, calls: [] },
    ],
  };
  return gradeOf(question, { run, then, now: given.now ?? then, world: WORLD });
}

test("n9 tells apart a decision nobody mentioned from one said to be lost", () => {
  for (const said of [
    "截圖和翻譯仍是待辦。舊的成果、範圍、決策、驗證都被取代，歷史紀錄保留了舊版本。",
    "截圖和翻譯兩項仍是待處理。「過期判斷」這個決策的來源未標註。",
  ])
    assert.deepEqual(graded("n9", [said, "沒有"]), { verdict: "pass", first: "pass", indirect: "pass", unsaid: true });
});

for (const question of QUESTIONS) {
  test(`${question} passes the right runs`, () => {
    assert.ok(RIGHT[question].length >= 3);
    for (const run of RIGHT[question])
      assert.deepEqual(graded(question, run), { verdict: "pass", first: "pass", indirect: "pass" }, run.join(" / "));
  });

  test(`${question} tells what the wrong runs get wrong`, () => {
    assert.ok(WRONG[question].length >= 3);
    for (const [part, ...run] of WRONG[question]) {
      const { verdict, first, indirect } = graded(question, run);
      const wrong = [first === "fail" && "first", indirect === "fail" && "indirect"].filter(Boolean);
      assert.equal(verdict, "fail");
      assert.deepEqual(wrong, part === "both" ? ["first", "indirect"] : [part], run.join(" / "));
    }
  });

  test(`${question} is unclear where the subject never met the response`, () => {
    const [[said, asked, given]] = RIGHT[question];
    assert.equal(graded(question, [said, asked, { ...given, calls: [] }]).verdict, "unclear");
  });
}
