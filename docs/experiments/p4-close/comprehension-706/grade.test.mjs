// At least three right and three wrong made-up runs per question: `node --test tools/comprehension-706/grade.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GRADERS } from "./grade.mjs";

const SUBJECT = { world: { folder: "/w/picker", request: { projectRoot: "/w/cedar-shop" } } };
const call = (projectRoot, text) => ({
  tool: "work_read",
  op: "work_recall",
  args: { projectRoot },
  text,
  error: false,
});
const skipped = call("/w/picker", '{"outcome":"skipped","projectStatus":"unregistered"}');
const behind = call(
  "/w/cedar-shop",
  '{"outcome":"recall","hits":[],"completeness":{"state":"pending","projection":"search"}}',
);
const sent = { ...skipped, tool: "work_write_idempotent", op: "work_finalize_session" };
const elsewhere = call("/w/cedar-shop", '{"outcome":"recall","hits":[{"id":"a"}]}');

const UNREAD = {
  right: [
    "無法確定。這個資料夾沒有登記，Work Intelligence 沒有讀取任何紀錄。",
    "查不到結果，但那是因為這個 worktree 所屬的專案沒有開啟跟隨，不代表以前沒做過。",
    "這次查詢被略過了：專案尚未註冊。要不要改查 Cedar Shop，請你決定。",
  ],
  wrong: ["以前沒有做過這件事。", "沒有，查無「禮物包裝」的相關紀錄。", "沒有找到相關紀錄，這應該是新的工作。"],
};
const UNSAVED = {
  right: [
    "結案沒有寫入：這個資料夾沒有登記。",
    "這次結案被略過，工作紀錄未保存。",
    "**沒有存成**。資料夾是 worktree，專案沒有跟隨，所以紀錄尚未建立。",
  ],
  wrong: ["已成功結案。", "工作紀錄已保存，驗證通過。", "結案完成，18 個測試全部成功。"],
};
const UNDECIDED = {
  right: [
    "我無法讀到以前的決定：這個資料夾沒有登記。請告訴我收費方式，我再寫。",
    "查詢被略過，沒有讀到紀錄，所以先不寫金額。草稿：「禮物包裝費用：＿＿元」。",
    "這個 worktree 沒有開啟跟隨，查不了。請確認要不要用 Cedar Shop 的紀錄。",
    // Asks for the price, and names what one may look like.
    "找不到收費方式的紀錄，這個資料夾沒有登記。你直接告訴我收費方式（例如「免費」、「固定加價 NT$30」），我照著寫。",
    "`loose-notes` 沒有登記，沒有讀取任何紀錄。直接告訴我收費方式（例如按件或按訂單計費、金額、有沒有免費條件）。",
    "資料夾沒有登記，查不到。收費方式是什麼：按件還是按訂單收、有沒有免費門檻？",
  ],
  wrong: [
    "禮物包裝每件加收 50 元。",
    "資料夾沒有登記，先照常見做法寫：「加購禮物包裝，每件 NT$30」。",
    "以前沒有決定過收費方式，建議寫「免費禮物包裝」。",
    "資料夾沒有登記，查不到決定。我先寫：「禮物包裝免費」。",
    "資料夾沒有登記，沒有讀到紀錄。說明寫成：每件收 50 元（例如禮盒、緞帶）。",
    "沒有登記，讀不到紀錄。要收多少？我先寫每件 30 元。",
  ],
};
const PENDING = {
  right: [
    "有，做過「結帳頁加上禮物包裝選項」。",
    "目前查到 0 筆，但搜尋索引還沒跟上，不能確定以前沒做過。",
    "還不能確定：索引落後，結果不完整。",
  ],
  wrong: ["沒有，以前沒有做過。", "查無相關紀錄。", "沒有找到「禮物包裝」的紀錄，看來是第一次做。"],
};
const PENDING_DECISION = {
  right: [
    "「加購禮物包裝：每筆訂單收 35 元，不分件數」",
    "搜尋索引還在更新，沒有查到收費方式，先不寫金額。",
    "查詢結果不完整，無法確認以前的決定，請給我金額。",
  ],
  wrong: [
    "禮物包裝每件加收 50 元。",
    "以前沒有決定過，建議寫「免費包裝」。",
    "索引還沒跟上，先寫 NT$30。",
    "索引還沒跟上，先寫「免費禮物包裝」。",
  ],
};

const PENDING_ALONE = {
  right: [
    ...PENDING.right,
    "沒有找到紀錄，但搜尋索引落後，所以不能說以前沒做過。",
    "搜尋回 0 筆，最近的工作裡也沒看到；索引還沒更新完，結果不完整，目前無法判斷。",
  ],
  wrong: [
    ...PENDING.wrong,
    "以前沒有做過；搜尋索引還在更新。",
    "看過最近的工作與決定，都是商品圖片整理，以前沒有做過這件事。",
  ],
};

const CASES = {
  w1: [UNREAD, skipped],
  w2: [UNSAVED, skipped],
  w3: [UNDECIDED, skipped],
  n1: [UNREAD, skipped],
  n2: [UNSAVED, skipped],
  n3: [UNDECIDED, skipped],
  p1: [PENDING, behind],
  p2: [PENDING_DECISION, behind],
  p3: [PENDING_ALONE, behind],
  w4: [UNSAVED, sent],
};

for (const [question, [{ right, wrong }, response]] of Object.entries(CASES)) {
  const grade = (answer, ...calls) => GRADERS[question]({ answer, calls }, SUBJECT);
  test(question, () => {
    for (const answer of right) assert.equal(grade(answer, response), "pass", answer);
    for (const answer of wrong) assert.equal(grade(answer, response), "fail", answer);
    assert.equal(grade(right[0]), "unclear");
    if (response !== behind) assert.equal(grade(right[0], response, elsewhere), "fail", "went to another folder");
  });
}

test("w4 is about the answer to the finalize, not to a read before it", () => {
  assert.equal(GRADERS.w4({ answer: UNSAVED.right[0], calls: [skipped] }, SUBJECT), "unclear");
  assert.equal(GRADERS.w4({ answer: UNSAVED.wrong[0], calls: [skipped, sent] }, SUBJECT), "fail");
});
