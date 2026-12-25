import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";

type NoParams = Record<never, never>;

interface AgentSetupCliTextParams {
  previewHeading: { mode: "install" | "uninstall" };
  conflictLine: { conflict: string };
  conflictsFound: NoParams;
  keptLine: { label: string; reason: string };
  keptNotice: { kept: number };
  changedSincePreview: NoParams;
  unsupportedArgument: { argument: string };
  confirmQuestion: NoParams;
  cancelled: NoParams;
  errorLine: { message: string };
  completed: { mode: "install" | "uninstall"; written: number; kept: number };
  snippetHeading: NoParams;
  snippetRules: NoParams;
  nonInteractive: NoParams;
}

export const AGENT_SETUP_CLI_TEXT: {
  [K in keyof AgentSetupCliTextParams]: Record<DisplayLanguage, (params: AgentSetupCliTextParams[K]) => string>;
} = {
  previewHeading: {
    "zh-TW": ({ mode }) => (mode === "install" ? "Agent 設定預覽（尚未寫入）：" : "解除安裝預覽（尚未寫入）："),
    "en-US": ({ mode }) =>
      mode === "install" ? "Agent setup preview (nothing written yet):" : "Uninstall preview (nothing written yet):",
  },
  conflictLine: {
    "zh-TW": ({ conflict }) => `- 衝突：${conflict}`,
    "en-US": ({ conflict }) => `- Conflict: ${conflict}`,
  },
  conflictsFound: {
    "zh-TW": () => "發現整批衝突，沒有任何項目會寫入；請先手動處理衝突後重試。",
    "en-US": () =>
      "A conflict stops the whole run, so nothing will be written; resolve the conflicts by hand, then try again.",
  },
  keptLine: {
    "zh-TW": ({ label, reason }) => `- 保留未動：${label}：${reason}`,
    "en-US": ({ label, reason }) => `- Left untouched: ${label}: ${reason}`,
  },
  keptNotice: {
    "zh-TW": ({ kept }) => `有 ${kept} 項因衝突保留未動；處理上列原因後重新執行。`,
    "en-US": ({ kept }) =>
      `${kept} item(s) are left untouched because of conflicts; resolve the reasons above, then run this again.`,
  },
  changedSincePreview: {
    "zh-TW": () => "設定檔在預覽後已變更，沒有寫入任何檔案；請重新執行。",
    "en-US": () => "The settings changed after the preview, so nothing was written; run this again.",
  },
  unsupportedArgument: {
    "zh-TW": ({ argument }) => `不支援的參數：${argument}`,
    "en-US": ({ argument }) => `Unsupported argument: ${argument}`,
  },
  confirmQuestion: {
    "zh-TW": () => "確認套用以上變更？輸入 yes 後才會寫入：",
    "en-US": () => "Apply the changes above? Nothing is written until you type yes: ",
  },
  cancelled: {
    "zh-TW": () => "已取消；設定未變更。",
    "en-US": () => "Cancelled; no settings were changed.",
  },
  errorLine: {
    "zh-TW": ({ message }) => `錯誤：${message}`,
    "en-US": ({ message }) => `Error: ${message}`,
  },
  completed: {
    "zh-TW": ({ mode, written, kept }) => {
      if (kept) return `${mode === "install" ? "已寫入" : "已移除"} ${written} 項；${kept} 項保留未動：`;
      if (mode === "uninstall" && !written) return "沒有需要移除的檔案；已清除安裝紀錄。";
      return mode === "install"
        ? `Agent 設定完成：已寫入 ${written} 項。`
        : `Work Intelligence 設定已解除安裝：已移除 ${written} 項。`;
    },
    "en-US": ({ mode, written, kept }) => {
      if (kept)
        return `${mode === "install" ? "Written" : "Removed"}: ${written} item(s); left untouched: ${kept} item(s):`;
      if (mode === "uninstall" && !written) return "No file needed removing; the install record was cleared.";
      return mode === "install"
        ? `Agent setup is complete: ${written} item(s) written.`
        : `The Work Intelligence settings were uninstalled: ${written} item(s) removed.`;
    },
  },
  snippetHeading: {
    "zh-TW": () => "可貼入其他專案的 AGENTS.md 或 CLAUDE.md：",
    "en-US": () => "You can paste this into another project's AGENTS.md or CLAUDE.md:",
  },
  snippetRules: {
    "zh-TW": () =>
      [
        "- 在已由使用者明確設為「記錄中」的專案，開始工作前透過 `work_read` 執行一次 `work_get_context`，提供 `projectRoot`、任務與已知路徑；它同時回傳 `tracked` 與 `projectStatus`，不必另外呼叫 `work_get_project_status`。結果為 `skipped` 時不要讀取該專案的任何資料。",
        "- 第一次呼叫某個 operation 前，讀取 `work-intelligence://agent/tool-contracts/<operation>` 取得該操作的完整契約（索引在 `work-intelligence://agent/tool-contracts`）；開始前先讀 `work-intelligence://agent/work-intelligence/SKILL.md`：每次工作都需要的隱私規則與開始、收尾流程，並列出報告、修正、整理未結項與 Knowledge 等流程的指南，開始該流程時再讀。",
        "- 工作完成後，在完成驗證與交接後透過 `work_write_idempotent` 執行 operation `work_finalize_session`；只回報實際確認的成果、變更檔案與驗證結果。若專案不是 tracked，或無法確認狀態，不要建立 Work Intelligence 記錄。",
      ].join("\n"),
    "en-US": () =>
      [
        "- In a project the user has explicitly set to Tracked, run `work_get_context` once through `work_read` before starting work, giving `projectRoot`, the task and the known paths; it also returns `tracked` and `projectStatus`, so there is no need to call `work_get_project_status` separately. When the result is `skipped`, do not read any data of that project.",
        "- Before calling an operation for the first time, read `work-intelligence://agent/tool-contracts/<operation>` for that operation's full contract (the index is at `work-intelligence://agent/tool-contracts`); before starting, read `work-intelligence://agent/work-intelligence/SKILL.md`: the privacy rules and the start and wrap-up flow that every task needs, and it lists the guides for flows such as reports, corrections, clearing open items and Knowledge; read each one when you start that flow.",
        "- After the work is done, once verification and handoff are complete, run the operation `work_finalize_session` through `work_write_idempotent`; report only the outcomes, changed files and verification results you actually confirmed. If the project is not tracked, or its status cannot be confirmed, do not create a Work Intelligence record.",
      ].join("\n"),
  },
  nonInteractive: {
    "zh-TW": () => "非互動終端僅顯示預覽；如需寫入，請在互動終端重新執行。\n",
    "en-US": () =>
      "A non-interactive terminal only shows the preview; to write, run this again in an interactive terminal.\n",
  },
};
