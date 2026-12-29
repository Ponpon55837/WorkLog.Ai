import { describe, expect, it } from "vitest";
import { counted, REPORT_WORKS_TEXT } from "../../packages/core/src/index.js";

const zh = REPORT_WORKS_TEXT["zh-TW"];
const en = REPORT_WORKS_TEXT["en-US"];

describe("the words of a report written by work", () => {
  it("puts one as one and any other number as many", () => {
    expect([0, 1, 2].map((count) => counted(count, "item", "items"))).toEqual(["0 items", "1 item", "2 items"]);
  });

  it.each([
    [zh.more(2), "另有 2 件，見下面。"],
    [zh.openItems(2), "2 項待辦沒關"],
    [zh.failureLeft("partial", 2), "最後一次通過（有沒驗到的），但之前有 2 筆沒通過，沒看到後來怎麼處理"],
    [zh.continuedIn("A"), "之後接到「A」"],
    [zh.then("通過", "B"), "當時：通過 → B"],
    [zh.before("通過", "B"), "引用的紀錄：通過；B"],
    [zh.after("A", "完成"), "之後「A」：完成"],
    [zh.later("A", "完成"), "另一筆「A」：完成"],
    [zh.voided(2), "另有 2 筆已作廢，不列。"],
    [zh.unreadable(2), "另有 2 筆不在這台電腦，或專案目前不在追蹤中。"],
    [zh.projectMore("P", 2, 0), "P：另有 2 筆"],
    [zh.projectMore("P", 2, 1), "P：另有 2 筆，其中 1 筆還沒完成"],
    [zh.running(2), "現在還在進行的 2 件："],
    [zh.moreWorks(2), "另有 2 件"],
    [zh.files(5), "等 5 個檔案"],
    [zh.moreItems(2), "另有 2 項"],
    [zh.workRecords(2), "根據 2 筆工作記錄"],
    [zh.statusAsOf("09:00"), "狀態以 09:00 的記錄為準"],
    [zh.adjusted(2), "版面調整第 2 次"],
    [zh.aside("A"), "（A）"],
    [en.more(2), "2 more below."],
    [en.openItems(1), "1 open item"],
    [
      en.failureLeft("failed", 1),
      "The last run failed, but 1 earlier record did not pass and nothing later picks it up",
    ],
    [
      en.failureLeft("passed", 2),
      "The last run passed, but 2 earlier records did not pass and nothing later picks them up",
    ],
    [en.continuedIn("A"), "carried on in “A”"],
    [en.then("passed", "B"), "Then: passed → B"],
    [en.before("passed", "B"), "Cited record: passed; B"],
    [en.after("A", "Done"), "since “A”: Done"],
    [en.later("A", "Done"), "another record “A”: Done"],
    [en.voided(1), "1 voided record not listed."],
    [en.unreadable(2), "2 records are not on this computer or in a project that is not tracked now."],
    [en.projectMore("P", 2, 0), "P: 2 more"],
    [en.projectMore("P", 2, 1), "P: 2 more, 1 unfinished"],
    [en.running(2), "Still in progress now (2): "],
    [en.moreWorks(2), "2 more"],
    [en.files(5), "and more (5 files in all)"],
    [en.moreItems(2), "2 more"],
    [en.workRecords(1), "Based on 1 work record"],
    [en.statusAsOf("09:00"), "status as of 09:00"],
    [en.adjusted(1), "layout adjusted once"],
    [en.adjusted(2), "layout adjusted 2 times"],
    [en.aside("A"), " (A)"],
  ])("reads %j", (said, expected) => {
    expect(said).toBe(expected);
  });
});
