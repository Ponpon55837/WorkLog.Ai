import type { AgentsResult } from "./agents-state.js";
import { formatMessage, type ShellLocale } from "./i18n.js";
import { setupMessages } from "./setup-i18n.js";

export interface AgentRemoveMessages {
  readonly agentsRemove: string;
  readonly agentsRemoveHint: string;
  readonly agentsRemovePreviewHeading: string;
  readonly agentsRemoveApply: string;
  readonly agentsRemoveNothing: string;
  readonly agentsRemoved: string;
  readonly agentsRemovedNothing: string;
  readonly agentsRemovedPartly: string;
}

const zhTW: AgentRemoveMessages = {
  agentsRemove: "移除 Agent 設定",
  agentsRemoveHint: "只會移除 App 寫入的項目；Agent 其他的設定不會動。按「確認移除」之前不會寫入任何檔案。",
  agentsRemovePreviewHeading: "將要移除的設定",
  agentsRemoveApply: "確認移除",
  agentsRemoveNothing: "沒有可以移除的 Work Intelligence 設定。",
  agentsRemoved: "已移除 {count} 項。請重新開啟 Agent。",
  agentsRemovedNothing: "沒有需要移除的檔案；已清除安裝紀錄。",
  agentsRemovedPartly: "已移除 {count} 項；{kept} 項保留未動。請重新開啟 Agent。",
};

const en: AgentRemoveMessages = {
  agentsRemove: "Remove Agent setup",
  agentsRemoveHint:
    "Only what the App wrote is removed; the rest of the Agent's settings stay as they are. Nothing is written until you press “Confirm removal”.",
  agentsRemovePreviewHeading: "Settings that will be removed",
  agentsRemoveApply: "Confirm removal",
  agentsRemoveNothing: "There is no Work Intelligence setup to remove.",
  agentsRemoved: "Removed {count} item(s). Reopen your Agent.",
  agentsRemovedNothing: "No file needed removing; the install record was cleared.",
  agentsRemovedPartly: "Removed {count} item(s); {kept} item(s) left untouched. Reopen your Agent.",
};

export function agentRemoveMessages(locale: ShellLocale): AgentRemoveMessages {
  return locale === "zh-TW" ? zhTW : en;
}

export function agentsResultMessage(result: AgentsResult | null, locale: ShellLocale): string | undefined {
  if (!result) return undefined;
  const text = setupMessages(locale);
  if (result.kind === "applied" || result.kind === "removed") {
    const removal = agentRemoveMessages(locale);
    const count = String(result.changed);
    if (result.kept.length === 0) {
      if (result.kind === "removed" && result.changed === 0) return removal.agentsRemovedNothing;
      return formatMessage(result.kind === "applied" ? text.agentsApplied : removal.agentsRemoved, { count });
    }
    const partly = result.kind === "applied" ? text.agentsAppliedPartly : removal.agentsRemovedPartly;
    return formatMessage(partly, { count, kept: String(result.kept.length) });
  }
  if (result.kind === "changed-since-preview") return text.agentsChangedSincePreview;
  if (result.kind === "undone") return text.agentsUndone;
  if (result.kind === "nothing-to-undo") return text.agentsNothingToUndo;
  if (result.code === "location-moved") return text.agentsUndoMoved;
  if (result.manualRepairDisplay) return formatMessage(text.agentsManualRepair, { path: result.manualRepairDisplay });
  return formatMessage(text.agentsFailed, { code: result.code });
}
