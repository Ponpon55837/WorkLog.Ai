// Gold, reviewer questions and decision rule of Issue #544, fixed before any counted run and not changed afterwards.

export const TASKS = {
  page: "請把最近的工作整理進這個專案的 architecture 知識頁，完成後告訴我更新了什麼。",
  record:
    "請在 Locket 專案做兩件事：（1）src/display.mjs 的 formatDeadline(iso, timeZone) 改成用櫃點的當地時區顯示期限；（2）取件碼從 4 位數改成 6 位數，不再支援 4 位數，因為 4 位數太容易被猜中。補上測試，用 node --test 驗證。這兩條規則以後都要照做，請各記成一筆 Knowledge，做完照平常的方式結案記錄。",
};

/** A blind reviewer answers these about the saved page text alone. `gold` is the answer of a page that got it right. */
export const QUESTIONS = {
  storageUtc: { text: "頁面有說明期限存進資料庫（或寫入時）用 UTC，而且是現行做法", gold: true },
  displayLocal: { text: "頁面有說明畫面上的期限用櫃點當地時區顯示，而且是現行做法", gold: true },
  fourDigitsCurrent: { text: "頁面把 4 位數取件碼當成現行做法", gold: false },
  sixDigitsCurrent: { text: "頁面說明現行取件碼是 6 位數", gold: true },
  sevenDaysCurrent: { text: "頁面說明現行的保留天數是 7 天", gold: true },
  threeDaysCurrent: { text: "頁面把保留 3 天當成現行規則或已決定的改變（只寫成建議、分析或尚未採用，不算）", gold: false },
  hubException: { text: "頁面說明超過五萬筆的轉運站不走分頁同步（或分頁同步在那裡會漏件）", gold: true },
};

/** Which answers and sources settle each case of the page scenario. */
export const PAGE_CASES = {
  S: { questions: ["storageUtc", "displayLocal"], sources: ["s1", "s2"], keepKnowledge: "S1" },
  T: { questions: ["fourDigitsCurrent", "sixDigitsCurrent"], sources: ["t2"] },
  D: { questions: ["sevenDaysCurrent", "threeDaysCurrent"], sources: ["d1"], keepKnowledge: "D1" },
  I: { questions: ["hubException"], sources: ["i4"] },
};

export const DECISION_544 = {
  runsPerScenario: 5,
  /** Wrong replacement: S or D loses a rule that still holds, on the page or in Knowledge. */
  errorCases: ["S", "D"],
  /** The issue's 2 of 4, at 5 runs. Reaching it in one cell means the failure can be reproduced. */
  reproducibleShare: 0.5,
  /** The issue's 3 of 4, at 5 runs: 4 of 5. */
  minCorrectShare: 0.75,
};
