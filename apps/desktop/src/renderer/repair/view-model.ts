import type { AppTab, RepairRecoveryNotice, RepairState } from "@work-intelligence/desktop-core";
import { formatMessage, type ShellMessages, type UpdateButton } from "@work-intelligence/desktop-core/shell/i18n";
import type { SetupMessages } from "@work-intelligence/desktop-core/shell/setup-i18n";

export interface RecoveryBannerText {
  readonly message: string;
  readonly nextStep: string;
  readonly tab: AppTab;
  readonly openTabLabel: string;
}

/**
 * What the window says while a step runs (G1, S-3): every entry point that may upgrade the database says the update is
 * in progress, with the same words; a copy says it copies first.
 */
export function workingText(
  messages: Pick<ShellMessages, "migrationWorking">,
  step: { readonly copying: string } | { readonly starting: string },
  migrates: boolean,
): string {
  if ("copying" in step) return migrates ? `${step.copying} ${messages.migrationWorking}` : step.copying;
  return migrates ? messages.migrationWorking : step.starting;
}

export function listText(text: SetupMessages, items: readonly string[]): string {
  return items.join(text.setupListSeparator);
}

/** A found database's project count, followed by the names when it gave any. */
export function projectsText(text: SetupMessages, count: number, names: readonly string[]): string {
  const counted = formatMessage(text.setupProjectCount, { count: String(count) });
  return names.length > 0 ? `${counted}${text.setupDetailSeparator}${listText(text, names)}` : counted;
}

export function recoveryBannerText(notice: RepairRecoveryNotice, messages: ShellMessages): RecoveryBannerText {
  const values = {
    port: String(notice.port ?? ""),
    attempted: String(notice.attemptedPort ?? ""),
    operation: messages.recoveryOperationNames[notice.operation],
    file: notice.file ?? "",
  };
  const tab: AppTab = notice.kind === "needs-repair" || notice.kind === "journal-unreadable" ? "status" : notice.tab;
  return {
    message: formatMessage(messages.recoveryNotices[notice.kind], values),
    nextStep: messages.recoveryNextSteps[notice.kind],
    tab,
    openTabLabel: formatMessage(messages.recoveryOpenTab, { tab: messages.tabLabels[tab] }),
  };
}

export function isBlockingDatabase(state: Pick<RepairState, "owner" | "database" | "candidates">): boolean {
  if (state.owner !== "NEEDS_REPAIR") return false;
  return state.database.status !== "ok" || state.candidates.length > 0 || state.database.storageRisk !== undefined;
}

export function migrationOffer(state: Pick<RepairState, "database" | "actions">): UpdateButton {
  if (state.database.status !== "needs-migration") return null;
  if (state.actions.some((action) => action.id === "approve-migration")) return "approve";
  return state.database.storageRisk?.canCopyToLocal ? "copy" : null;
}

export function retryIsPrimary(state: Pick<RepairState, "database">): boolean {
  return state.database.status !== "needs-migration";
}

// The retry id is fresh in every snapshot and read when a button is pressed, so it is left out.
export function panelInputs(tab: AppTab, state: RepairState): unknown {
  if (tab === "settings")
    return {
      locale: state.locale,
      port: state.port,
      update: state.update,
      loginItem: state.loginItem,
      language: state.language,
      backupDirectory: state.backupDirectory,
    };
  const {
    retryOperationId: _retry,
    port: _port,
    update: _update,
    loginItem: _loginItem,
    language: _language,
    backupDirectory: _backupDirectory,
    shell: _shell,
    ...rest
  } = state;
  return rest;
}
