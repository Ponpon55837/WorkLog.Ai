import { beforeAll, describe, expect, it } from "vitest";
import type { ClosingSession, NextStepStatus } from "@work-intelligence/core";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { closingLabel, closingMarks, closingSentence, closingText } from "../../../apps/web/src/utils/item-closing.js";

const closer = (verification: ClosingSession["verification"] = "passed"): ClosingSession => ({
  id: "later",
  title: "補測換日",
  completedAt: "2030-01-02T00:00:00.000Z",
  verification,
});
const done = (closing: Omit<NextStepStatus, "status">): NextStepStatus => ({ status: "completed", ...closing });
const dropped = (closing: Omit<NextStepStatus, "status">): NextStepStatus => ({ status: "not_needed", ...closing });

/** Each scenario: the item, its list label with the tone, and the sentence with its marks. */
const SCENARIOS: Record<string, [NextStepStatus, string | undefined, string | undefined]> = {
  pending: [{ status: "pending" }, undefined, undefined],
  "an item not here": [{ status: "unknown" }, undefined, undefined],
  "a later Session": [
    done({ closedBy: "later_session", closedBySession: closer() }),
    "neutral 後來的工作結案",
    "由「補測換日」結案",
  ],
  "a later Session that failed": [
    done({ closedBy: "later_session", closedBySession: closer("failed") }),
    "danger 結案的工作驗證失敗",
    "由「補測換日」結案，該工作驗證失敗",
  ],
  "a later Session nobody tested": [
    done({ closedBy: "later_session", closedBySession: closer("not_run") }),
    "neutral 後來的工作結案",
    "由「補測換日」結案，該工作的驗證：未執行",
  ],
  "a later Session whose verification cannot be read": [
    done({ closedBy: "later_session", closedBySession: { ...closer("not_supplied"), unreadable: ["verification"] } }),
    "neutral 該工作的驗證：無法讀取",
    "由「補測換日」結案，該工作的驗證：無法讀取",
  ],
  "a voided later Session": [
    done({ closedBy: "later_session", closedBySession: closer(), closingDoubt: "voided" }),
    "attention 結案的工作已作廢",
    "由「補測換日」結案，該工作已作廢",
  ],
  "a later Session that replaced it": [
    dropped({ closedBy: "later_session", closedBySession: closer() }),
    "neutral 後來的工作結案",
    "由「補測換日」取代",
  ],
  "a Session that is not here": [
    done({ closedBy: "later_session", closingDoubt: "closer_not_here" }),
    "neutral 結案的工作不在這台電腦上",
    "結案的工作不在這台電腦上",
  ],
  "two Sessions at once": [
    done({ closedBy: "later_session", closingDoubt: "several" }),
    "neutral 無法確定由誰結案",
    "兩台電腦同時結案，無法確定是哪一筆",
  ],
  "its own Session": [
    done({ closedBy: "self_reported", closedBySession: closer("failed") }),
    "danger 結案的工作驗證失敗",
    "來源工作自己標為完成，該工作驗證失敗",
  ],
  "dropped by its own Session": [
    dropped({ closedBy: "source_session" }),
    "neutral 來源工作更新時移除",
    "來源工作更新時移除",
  ],
  "a person": [done({ closedBy: "user" }), "neutral 手動結案", "手動結案"],
  "a person who no longer needs it": [dropped({ closedBy: "user" }), "neutral 手動標為不再需要", "手動標為不再需要"],
  "a cleanup": [
    done({ closedBy: "cleanup_review", closedByReview: { acknowledged: false, evidenceCount: 2 } }),
    "neutral Agent 整理未結項時結案",
    "Agent 整理未結項時結案，依據 2 筆工作",
  ],
  "a cleanup whose evidence is gone": [
    done({
      closedBy: "cleanup_review",
      closedByReview: { acknowledged: false, evidenceCount: 1 },
      closingDoubt: "voided",
    }),
    "attention 結案依據已作廢",
    "Agent 整理未結項時結案，依據 1 筆工作，結案依據已作廢",
  ],
  "a known limitation": [
    dropped({ closedBy: "cleanup_review", closedByReview: { acknowledged: true, evidenceCount: 0 } }),
    "neutral Agent 整理未結項時結案",
    "Agent 整理時列為已知限制",
  ],
  "an older version": [done({ closedBy: "migration" }), "neutral 未記錄由誰結案", "舊版留下的狀態，未記錄由誰結案"],
  "no record": [done({ closedBy: "unknown", closingDoubt: "no_event" }), "neutral 未記錄由誰結案", "未記錄由誰結案"],
};

describe("the words for who closed an item", () => {
  beforeAll(async () => {
    await loadCatalog("zh-TW");
    locale.value = "zh-TW";
  });

  it.each(Object.entries(SCENARIOS))("closed by %s", (_name, [item, label, text]) => {
    const mark = closingLabel(item);
    expect(mark && `${mark.tone} ${mark.label}`).toBe(label);
    expect(closingText(item)).toBe(text);
  });

  it("marks a closer that is voided and failed with both", () => {
    const item = done({ closedBy: "later_session", closedBySession: closer("failed"), closingDoubt: "voided" });
    expect(closingSentence(item)).toBe("由「補測換日」結案");
    expect(closingMarks(item).map((mark) => mark.tone)).toEqual(["attention", "danger"]);
  });
});
