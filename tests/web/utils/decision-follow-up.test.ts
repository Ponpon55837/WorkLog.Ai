import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DecisionFollowUp, DecisionFollowUpPart, SessionDecisionRecord } from "@work-intelligence/core";
import { loadCatalog, locale, type Locale } from "../../../apps/web/src/i18n/index.js";
import { decisionStanding } from "../../../apps/web/src/utils/decision-follow-up.js";

const OWN = "own-session";
const later = { id: "later", title: "R9" };
const other = { id: "other", title: "R8" };
const own = { id: OWN, title: "R0" };

const decision = (followUp?: DecisionFollowUp): SessionDecisionRecord => ({
  id: "d",
  sessionId: OWN,
  projectId: "p",
  position: 0,
  text: "D",
  origin: "user_requested",
  reviewStatus: "confirmed",
  ...(followUp ? { followUp } : {}),
});
const unknown = (part: Omit<DecisionFollowUpPart, "state">): DecisionFollowUp => ({
  state: "unknown",
  parts: [
    { state: "done", closedBySession: own },
    { state: "unknown", ...part },
  ],
});
const done = (...closers: DecisionFollowUpPart["closedBySession"][]): DecisionFollowUp => ({
  state: "done",
  parts: closers.map((closedBySession) => ({ state: "done", ...(closedBySession ? { closedBySession } : {}) })),
});
const openPart = (text: string): DecisionFollowUpPart => ({ state: "open", text });

/** Each scenario: the follow-up, then the label with its tone and the sentence beside it in both languages. */
const SCENARIOS: Record<string, [DecisionFollowUp | undefined, [string, string], [string, string]]> = {
  "one place left": [
    { state: "open", parts: [{ state: "done", text: "A" }, openPart("B")] },
    ["attention 還沒做完", "還剩 1 處：B"],
    ["attention Not done yet", "1 place left: B"],
  ],
  "several places left": [
    { state: "open", parts: [openPart("A"), openPart("B")] },
    ["attention 還沒做完", "還剩 2 處：A"],
    ["attention Not done yet", "2 places left: A"],
  ],
  "nobody said": [
    unknown({ reason: "unsaid" }),
    ["neutral 分不出來", "存檔時沒交代"],
    ["neutral Can't tell", "Nothing was said when the work was saved"],
  ],
  "its item is gone": [
    unknown({ reason: "missing" }),
    ["neutral 分不出來", "找不到它留下的未結項"],
    ["neutral Can't tell", "The open item it left cannot be found"],
  ],
  "its own work took it off": [
    unknown({ reason: "dropped", closedBySession: own }),
    ["neutral 分不出來", "存檔的工作後來拿掉了它，沒說做了沒"],
    ["neutral Can't tell", "Its own work took it off the list without saying whether it was done"],
  ],
  replaced: [
    unknown({ reason: "replaced", closedBySession: later }),
    ["neutral 分不出來", "後來的工作取代了它：R9"],
    ["neutral Can't tell", "Replaced by later work: R9"],
  ],
  "replaced by work without a name": [
    unknown({ reason: "replaced" }),
    ["neutral 分不出來", "後來的工作取代了它"],
    ["neutral Can't tell", "Replaced by later work"],
  ],
  voided: [
    unknown({ reason: "voided", closedBySession: later }),
    ["neutral 分不出來", "結案的那筆工作已作廢：R9"],
    ["neutral Can't tell", "The work that closed it was voided: R9"],
  ],
  deleted: [
    unknown({ reason: "voided" }),
    ["neutral 分不出來", "結案的那筆工作已作廢或刪除"],
    ["neutral Can't tell", "The work that closed it was voided or deleted"],
  ],
  "done by one later work": [
    done(own, later, later),
    ["success 做完", "後來的工作做完最後一處：R9"],
    ["success Done", "Later work did the last place: R9"],
  ],
  "done by several, so none is known to be the last": [
    done(later, other),
    ["success 做完", "每一處都結掉了"],
    ["success Done", "Every place is closed"],
  ],
  "done in part by hand": [
    done(later, undefined),
    ["success 做完", "每一處都結掉了"],
    ["success Done", "Every place is closed"],
  ],
  "only the Agent said so": [
    { state: "done", selfReported: true, parts: [] },
    ["neutral Agent 說做完", "只有存檔時這樣說，沒有後來的工作佐證"],
    ["neutral Agent said done", "Only said when it was saved; no later work backs it up"],
  ],
  "work that failed its checks": [
    { ...done(later), sourceState: "verification_failed" },
    ["success 做完", "後來的工作做完最後一處：R9，依據的工作驗證失敗"],
    ["success Done", "Later work did the last place: R9; the work it rests on failed verification"],
  ],
  "not needed": [
    { state: "not_needed", parts: [{ state: "not_needed" }] },
    ["neutral 不需要動手", ""],
    ["neutral No action needed", ""],
  ],
  "not needed, on work that failed its checks": [
    { state: "not_needed", sourceState: "verification_failed", parts: [] },
    ["neutral 不需要動手", "依據的工作驗證失敗"],
    ["neutral No action needed", "the work it rests on failed verification"],
  ],
  rule: [
    { state: "rule", parts: [] },
    ["neutral 準則", "以後的工作都要照做，沒有做完的時候"],
    ["neutral Rule", "Applies to all later work and is never finished"],
  ],
  "no answer of the server": [
    undefined,
    ["neutral 分不出來", "這次讀不到它的狀態"],
    ["neutral Can't tell", "Its state could not be read this time"],
  ],
  "a state this page does not know": [
    { state: "toString" as DecisionFollowUp["state"], parts: [] },
    ["neutral 分不出來", "這次讀不到它的狀態"],
    ["neutral Can't tell", "Its state could not be read this time"],
  ],
};

describe("decisionStanding", () => {
  const before = locale.value;
  beforeAll(() => loadCatalog("en-US"));
  afterAll(() => {
    locale.value = before;
  });

  it.each(Object.entries(SCENARIOS))("%s", (_name, [followUp, zh, en]) => {
    const said = (language: Locale) => {
      locale.value = language;
      const { visual, note } = decisionStanding(decision(followUp))!;
      return [`${visual.tone} ${visual.label}`, note];
    };
    expect(said("zh-TW")).toEqual(zh);
    expect(said("en-US")).toEqual(en);
    expect(en.join("")).not.toMatch(/\p{Script=Han}/u);
  });

  it("says nothing of a decision the user did not make, whatever came with it", () => {
    const followUp = done(later);
    expect(decisionStanding({ ...decision(followUp), origin: "agent_autonomous" })).toBeUndefined();
    expect(decisionStanding({ ...decision(followUp), origin: "unspecified" })).toBeUndefined();
  });
});
