// The schemes that are run on the same histories. `right` schemes must never say what is not so; `wrong` ones must be caught.
import {
  alwaysUnknown,
  byItsSession,
  byOpenItem,
  byPosition,
  byWhatIsLeft,
  byWhatIsLeftDeep,
  silenceIsDone,
} from "./formulas.mjs";

const PROPOSED = { links: "atomic", newItem: "unsaid", linkMerge: "session", missing: "unsaid", ruleFirst: false };
const ADVISED = { ...PROPOSED, links: "column", newItem: "kept" };

export const SCHEMES = {
  建議方案: { kind: "right", rules: PROPOSED, read: byWhatIsLeft() },
  "建議方案＋看穿取代": { kind: "studied", rules: PROPOSED, read: byWhatIsLeftDeep },
  "不做（一律分不出來）": { kind: "right", rules: PROPOSED, read: alwaysUnknown },
  初步想法: { kind: "studied", rules: { ...ADVISED, links: "atomic" }, read: byOpenItem },
  顧問方案: { kind: "studied", rules: ADVISED, read: byWhatIsLeft({ evidence: false }) },
  "錯版：沒交代當成做完": { kind: "wrong", rules: PROPOSED, read: silenceIsDone },
  "錯版：用清單位置記": { kind: "wrong", rules: { ...PROPOSED, links: "position" }, read: byPosition },
  "錯版：一筆未結項只認一個決定": { kind: "wrong", rules: { ...PROPOSED, links: "column" }, read: byWhatIsLeft() },
  "錯版：關聯跟著未結項逐列合併": {
    kind: "wrong",
    rules: { ...PROPOSED, links: "column", linkMerge: "item" },
    read: byWhatIsLeft(),
  },
  "錯版：新增未結項卻沒重新交代，照舊算": {
    kind: "wrong",
    rules: { ...PROPOSED, newItem: "kept" },
    read: byWhatIsLeft(),
  },
  "錯版：只數新建的列，放回來與改字不算": {
    kind: "wrong",
    rules: { ...PROPOSED, newItem: "created" },
    read: byWhatIsLeft(),
  },
  "錯版：不看結案的工作是否作廢": { kind: "wrong", rules: PROPOSED, read: byWhatIsLeft({ evidence: false }) },
  "錯版：舊檔缺欄當成做完": { kind: "wrong", rules: { ...PROPOSED, missing: "here" }, read: byWhatIsLeft() },
  "錯版：準則蓋掉還沒做的": { kind: "wrong", rules: { ...PROPOSED, ruleFirst: true }, read: byWhatIsLeft() },
  "錯版：看同一筆工作的任何未結項": { kind: "wrong", rules: PROPOSED, read: byItsSession },
};
