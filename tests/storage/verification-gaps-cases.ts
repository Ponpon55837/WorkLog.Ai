// Synthetic sentences for the finalize "verification gaps" hint. `holdout` was committed before the rule was written;
// add new sentences to `dev`, never edit `holdout` to make a rule pass.
export type GapCaseCategory =
  "still_unverified" | "later_verified_same_scope" | "no_gap" | "partial" | "counts" | "mention_only";

export interface GapCase {
  id: string;
  set: "dev" | "holdout";
  category: GapCaseCategory;
  lang: "zh" | "en";
  expectHint: boolean;
  text: string;
}

type Row = readonly [expectHint: boolean, text: string];

function group(set: GapCase["set"], category: GapCaseCategory, lang: GapCase["lang"], rows: readonly Row[]): GapCase[] {
  return rows.map(([expectHint, text], index) => ({
    id: `${set}/${category}/${lang}/${index + 1}`,
    set,
    category,
    lang,
    expectHint,
    text,
  }));
}

export const GAP_CASES: readonly GapCase[] = [
  ...group("holdout", "still_unverified", "zh", [
    [true, "型別檢查與 lint 通過；Windows 安裝流程還沒測。"],
    [true, "API 測試全過，但行動版版面未實測。"],
    [true, "Linux 打包因缺少簽章金鑰而沒有跑。"],
    [true, "只在 Chrome 確認過，Firefox 尚未驗證。"],
  ]),
  ...group("holdout", "still_unverified", "en", [
    [true, "Typecheck and lint pass; the Windows installer is still untested."],
    [true, "All API tests passed, but the mobile layout hasn't been tested."],
    [true, "Linux packaging was skipped because the signing key is missing."],
    [true, "Checked in Chrome only. Firefox remains unverified."],
  ]),
  ...group("holdout", "later_verified_same_scope", "zh", [
    [false, "第一次沒有執行 e2e，之後已補跑並全部通過。"],
    [false, "原本 Safari 未驗證；後來在 Safari 補驗通過。"],
    [false, "打包測試先前未執行。重跑後通過。"],
    [false, "起初未測 Windows，已補測 Windows，結果正常。"],
  ]),
  ...group("holdout", "later_verified_same_scope", "en", [
    [false, "The e2e suite was not run at first; we ran it afterwards and everything passed."],
    [false, "Safari was not verified earlier. It was verified on Safari later the same day."],
    [false, "Packaging tests were not run before the fix, then re-run successfully."],
    [false, "Windows was initially untested. It has since been tested on Windows and works."],
  ]),
  ...group("holdout", "no_gap", "zh", [
    [false, "沒有任何未執行的測試。"],
    [false, "並無尚未驗證的範圍，CI 全綠。"],
    [false, "無未驗證項目。"],
    [false, "所有檢查都跑過了，沒有沒測的部分。"],
  ]),
  ...group("holdout", "no_gap", "en", [
    [false, "Nothing was left unverified."],
    [false, "There are no untested areas; CI is green."],
    [false, "No checks were not run."],
    [false, "Every platform was tested without any unverified path."],
  ]),
  ...group("holdout", "partial", "zh", [
    [true, "macOS 與 Windows 原本都未測；Windows 已補驗通過，macOS 仍未測。"],
    [true, "e2e 與壓力測試未執行。之後只補跑了 e2e。"],
    [true, "Safari 未驗證、Edge 未驗證；Edge 後來補驗完成。"],
    [true, "單元測試已重跑通過。實機仍未驗證。"],
  ]),
  ...group("holdout", "partial", "en", [
    [true, "macOS and Windows were both untested; Windows was rerun and passed, macOS is still untested."],
    [true, "The e2e and stress suites were not run. Only the e2e suite was rerun afterwards."],
    [true, "Safari was not verified and Edge was not verified; Edge passed on a later rerun."],
    [true, "Unit tests were re-run and passed. The physical device remains unverified."],
  ]),
  ...group("holdout", "counts", "zh", [
    [false, "340 項通過，0 項失敗，0 項未執行。"],
    [false, "未執行 0 項，通過 58 項。"],
    [true, "通過 120 項，另有 3 項未執行。"],
    [true, "10 個瀏覽器案例中有 2 個沒有執行。"],
  ]),
  ...group("holdout", "counts", "en", [
    [false, "340 passed, 0 failed, 0 not run."],
    [false, "Not run: 0. Passed: 58."],
    [true, "120 passed, 3 not run."],
    [true, "2 of 10 browser cases were not run."],
  ]),
  ...group("holdout", "mention_only", "zh", [
    [false, "新增狀態篩選的「未驗證」選項並通過測試。"],
    [false, "確認 `not_run` 與 `passed` 的顯示文字正確。"],
    [false, "修正「未執行」標籤在深色模式的對比。"],
    [false, "量測到的延遲未超過上限，測試通過。"],
  ]),
  ...group("holdout", "mention_only", "en", [
    [false, "Added a “not verified” option to the status filter; tests pass."],
    [false, "Confirmed the labels for `not_run` and `passed` render correctly."],
    [false, "Fixed the contrast of the “not run” badge in dark mode."],
    [false, "The docs now explain what not verified means; link check passed."],
  ]),

  ...group("dev", "still_unverified", "zh", [
    [true, "單元測試通過，macOS 實機尚未測試。"],
    [true, "單元測試通過，macOS 未驗證。"],
    [true, "lint 通過；e2e 未執行。"],
    [true, "沒有執行壓力測試。"],
    [true, "Windows 路徑行為未測試。"],
    [true, "iOS 實機未測。"],
    [true, "安裝程式沒測。"],
    [true, "沒有 macOS 機器，打包未驗證。"],
    [true, "Safari 未實測。"],
    [true, "e2e 未執行，待補跑。"],
    [true, "沒有 macOS 機器所以打包未驗證。"],
  ]),
  ...group("dev", "still_unverified", "en", [
    [true, "Unit tests passed. macOS was not tested."],
    [true, "Unit tests passed; e2e not run."],
    [true, "Windows not verified."],
    [true, "The installer is untested."],
    [true, "Safari was not yet verified."],
    [true, "The stress suite wasn't run."],
    [true, "No macOS machine, so packaging is not verified."],
    [true, "The device build has not been tested."],
    [true, "The installer wasn't tested."],
    [true, "Windows was not tested and needs a rerun."],
    [true, "No time so it was not tested."],
    [true, "The checks were not run and will be rerun tomorrow."],
  ]),
  ...group("dev", "later_verified_same_scope", "zh", [
    [false, "瀏覽器測試起初未執行，後來重跑並在所有目標瀏覽器通過。"],
    [false, "未執行的測試已補跑。"],
    [false, "Windows 原本未驗證。已補驗 Windows，通過。"],
    [false, "e2e 先前沒有執行；補跑 e2e 後全部通過。"],
    [false, "macOS 尚未測試。之後全部平台都已補測通過。"],
    [false, "實機未測，已補。"],
  ]),
  ...group("dev", "later_verified_same_scope", "en", [
    [false, "The browser test was not run initially. It was rerun and passed on all target browsers."],
    [false, "The unit tests were not run at first but were rerun and passed."],
    [false, "Windows was not verified. It was later verified on Windows."],
    [false, "e2e was not run earlier; the e2e suite later passed."],
    [false, "macOS was untested. All platforms were rerun and passed."],
    [false, "It was not tested at first; it was re-run and passed."],
    [false, "The suite was not run before; CI re-ran it."],
  ]),
  ...group("dev", "no_gap", "zh", [
    [false, "沒有未驗證的項目，所有平台均已通過。"],
    [false, "無未測試範圍。"],
    [false, "並無沒有執行的檢查。"],
    [false, "全部檢查通過，沒有尚未測試的部分。"],
    [false, "所有平台均已通過。"],
    [false, "無未執行項目。"],
  ]),
  ...group("dev", "no_gap", "en", [
    [false, "All checks passed."],
    [false, "There are no untested paths."],
    [false, "No tests were not run."],
    [false, "Nothing is unverified."],
    [false, "None of the platforms is untested."],
    [false, "Shipped without any unverified step."],
  ]),
  ...group("dev", "partial", "zh", [
    [true, "Linux 與 macOS 未測試。Linux 已補測通過。"],
    [true, "e2e 未執行；單元測試重跑通過。"],
    [true, "Windows 已補驗通過，macOS 仍未測。"],
    [true, "瀏覽器測試已重跑通過。實機尚未測試。"],
    [true, "Windows 未驗證。已補驗 Windows。Safari 尚未測試。"],
    [true, "Firefox 未測，Chrome 已補測。"],
    [true, "macOS 未測。Windows 已重跑通過。"],
    [true, "實機未測。瀏覽器測試已重跑通過。"],
    [true, "Safari 未驗證。單元測試已重跑通過。"],
    [true, "e2e 未執行。實機已重跑通過。"],
  ]),
  ...group("dev", "partial", "en", [
    [true, "Linux and macOS were not tested. Linux was rerun and passed."],
    [true, "e2e was not run; unit tests were rerun and passed."],
    [true, "Windows was rerun and passed; macOS is still untested."],
    [true, "The browser tests were rerun and passed. The device was not tested."],
    [true, "Windows was not verified. It was later verified on Windows. Safari was not tested."],
    [true, "Firefox was not tested, Chrome was rerun."],
  ]),
  ...group("dev", "counts", "zh", [
    [false, "120 項通過，0 項未執行。"],
    [false, "未驗證項目：0。"],
    [true, "5 項未執行。"],
    [true, "有 10 項沒有執行。"],
    [false, "120 項全部通過。"],
    [false, "0 個未測試案例。"],
  ]),
  ...group("dev", "counts", "en", [
    [false, "120 passed, 0 skipped"],
    [false, "120 passed, 0 not run."],
    [true, "118 passed, 2 not run."],
    [true, "10 tests not run."],
    [false, "0 untested files."],
    [false, "Version 2.0 passed all checks."],
  ]),
  ...group("dev", "mention_only", "zh", [
    [false, "Status stays not_run 直到有檢查執行。"],
    [false, "延遲未測得異常，檢查通過。"],
    [false, "容量未測量是既有行為的說明欄位名稱 `not_verified`。"],
    [false, "新增「未驗證範圍」欄位並通過測試。"],
    [false, "「未執行」狀態的圖示已更新。"],
    [false, "修正「尚未測試」篩選器的排序。"],
  ]),
  ...group("dev", "mention_only", "en", [
    [false, "Status stays not_run until a check runs."],
    [false, "Renamed the `not_verified` enum value; tests pass."],
    [false, "Added the “Not verified” field and its tests."],
    [false, "Updated the icon of the “not run” state."],
    [false, "Fixed sorting of the “untested” filter."],
    [false, "The `untested_paths` counter is now covered by a test."],
  ]),
];
