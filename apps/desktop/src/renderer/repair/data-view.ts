import type { RepairActionId, RepairState } from "@work-intelligence/desktop-core";
import type { ShellMessages } from "@work-intelligence/desktop-core/shell/i18n";
import { restoreMessages } from "@work-intelligence/desktop-core/shell/restore-i18n";
import { setupMessages } from "@work-intelligence/desktop-core/shell/setup-i18n";
import { databaseLabel } from "./badge.js";
import type { ViewContext } from "./context.js";
import { actions, button, checkbox, element, facts, hint, path, section } from "./dom.js";
import type { IconName } from "./icons.js";
import { maintenanceSection } from "./maintenance-view.js";
import { pageBar, type MenuAction } from "./page-bar.js";
import { restoreButtons, restoreMenuActions, restoreSection, type RestoreViewHost } from "./restore-view.js";
import { storageRiskNote } from "./storage-risk-card.js";
import { migrationOffer } from "./view-model.js";

const DATA_ACTIONS: Partial<Record<RepairActionId, IconName>> = {
  "choose-database": "choose",
  "open-database-folder": "folder",
  "open-backups-folder": "backups",
  "open-logs-folder": "logs",
};

function formatBackup(state: RepairState, messages: ShellMessages): string {
  const { lastBackup } = state;
  if (lastBackup.status === "none") return messages.quitNoBackup;
  if (lastBackup.status === "unknown") return messages.quitUnknownBackup;
  return new Intl.DateTimeFormat(state.locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(lastBackup.at),
  );
}

function actionLabel(id: RepairActionId, messages: ShellMessages): string {
  const labels: Partial<Record<RepairActionId, string>> = {
    "choose-database": messages.actionChooseDatabase,
    "open-database-folder": messages.actionOpenDatabaseFolder,
    "open-backups-folder": messages.actionOpenBackups,
    "open-logs-folder": messages.actionOpenLogs,
  };
  return labels[id] ?? id;
}

function copyButton(ctx: ViewContext, candidateId: string | undefined, forMigration = false): HTMLButtonElement {
  return button(
    forMigration ? ctx.messages.actionCopyAndMigrate : setupMessages(ctx.state.locale).storageCopyToLocal,
    candidateId === undefined ? "copy-to-local" : `copy-to-local:${candidateId}`,
    !ctx.busy,
    () => ctx.act.copyToLocal(candidateId, forMigration),
    forMigration,
  );
}

/** 「先備份再更新資料庫」: pressing it is the user's consent; main previews the file again and checks its storage. */
function approveMigrationButton(ctx: ViewContext): HTMLButtonElement {
  const action = ctx.state.actions.find((entry) => entry.id === "approve-migration");
  return button(
    ctx.messages.actionApproveMigration,
    "approve-migration",
    action?.enabled === true && !ctx.busy,
    () => ctx.act.perform("approve-migration"),
    true,
  );
}

/** 「撤銷沒有完成的變更」 for the database in use (no id) or a candidate row; main checks the verdict again. */
function undoButton(ctx: ViewContext, candidateId: string | undefined): HTMLButtonElement {
  return button(
    candidateId === undefined ? ctx.messages.actionUndoUnfinishedChange : ctx.messages.actionUndoAndCheck,
    candidateId === undefined ? "undo-unfinished-change" : `undo-unfinished-change:${candidateId}`,
    !ctx.busy,
    () => ctx.act.undoUnfinishedChange(candidateId),
  );
}

/** The database file in use, or the words for "none". */
export function databasePath(state: RepairState, messages: ShellMessages): Node | string {
  return state.database.display === null ? messages.repairNoDatabase : path(state.database.display);
}

/** The database in use: its facts, the storage-risk note, and what it needs the user to decide. */
export function databaseCard(ctx: ViewContext): HTMLElement {
  const { state, messages } = ctx;
  const content: Node[] = [
    facts(
      [messages.repairDatabaseHeading, databasePath(state, messages)],
      [messages.databaseStatusLabel, databaseLabel(messages, state.database.status)],
      [messages.lastBackupLabel, formatBackup(state, messages)],
    ),
  ];
  const offer = migrationOffer(state);
  if (offer === "approve") {
    content.push(hint(messages.repairOwnMigrationNote, "div"), actions(approveMigrationButton(ctx)));
  } else if (offer === "copy") {
    content.push(hint(messages.repairOwnMigrationCopyNote, "div"));
  }
  const unfinished = state.database.unfinishedChange;
  if (unfinished) {
    content.push(hint(messages.unfinishedChange[unfinished], "div"));
    const undo = state.actions.find((action) => action.id === "undo-unfinished-change");
    if (undo) content.push(actions(undoButton(ctx, undefined)));
  }
  if (state.database.storageRisk) {
    content.push(storageRiskNote(state.database.storageRisk));
    if (state.database.storageRisk.canCopyToLocal) content.push(actions(copyButton(ctx, undefined, offer === "copy")));
  }
  return section(messages.repairDatabaseHeading, ...content);
}

function candidateItem(ctx: ViewContext, candidate: RepairState["candidates"][number]): HTMLElement {
  const { messages, riskTicked } = ctx;
  // Only a database whose read-only preview said "ok" can be confirmed; one that needs a schema update only through the
  // button that says so: pressing it is the user's consent.
  const confirmLabel = candidate.needsMigration ? messages.repairConfirmMigrate : messages.repairConfirmCandidate;
  const parts: Node[] = [
    element("div", { className: "candidate-head" }, [
      path(candidate.display),
      // A preview that could not run says why (the runtime is missing, the check timed out, ...).
      databaseLabel(messages, candidate.status, candidate.errorCode),
    ]),
  ];
  const risk = candidate.storageRisk;
  if (risk) parts.push(storageRiskNote(risk));
  if (candidate.canConfirm) {
    if (candidate.needsMigration) parts.push(hint(messages.repairMigrationNote, "div"));
    // A risky file is confirmed only after the checkbox that states why; main checks it again.
    const consentText = risk?.consent;
    const confirmButton = button(
      confirmLabel,
      `candidate:${candidate.id}`,
      !ctx.busy && (consentText === undefined || riskTicked.has(candidate.id)),
      () => ctx.act.confirm(candidate.id, candidate.needsMigration, consentText !== undefined),
    );
    if (consentText !== undefined) {
      parts.push(
        checkbox(consentText, `risk:${candidate.id}`, riskTicked.has(candidate.id), !ctx.busy, (ticked) => {
          if (ticked) riskTicked.add(candidate.id);
          else riskTicked.delete(candidate.id);
          confirmButton.disabled = ctx.busy || !ticked;
        }),
      );
    }
    parts.push(actions(confirmButton));
  } else if (candidate.unfinishedChange) {
    parts.push(hint(messages.candidateUnfinishedChange[candidate.unfinishedChange], "div"));
    if (candidate.unfinishedChange === "allowed") parts.push(actions(undoButton(ctx, candidate.id)));
  } else if (!risk) {
    parts.push(hint(messages.repairCandidateNotUsable, "div"));
  }
  if (risk?.canCopyToLocal) parts.push(actions(copyButton(ctx, candidate.id)));
  return element("li", { className: "candidate" }, parts);
}

/** The databases found to choose from; null when there are none. */
export function candidatesCard(ctx: ViewContext): HTMLElement | null {
  const { state, messages } = ctx;
  if (state.candidates.length === 0) return null;
  const list = element("ul", { className: "list" });
  for (const candidate of state.candidates) list.append(candidateItem(ctx, candidate));
  return section(messages.repairCandidates, list);
}

/** Choose another database and open the folders, for the three dots of a page that shows the database. */
export function dataMenu(ctx: ViewContext): MenuAction[] {
  return ctx.state.actions.flatMap((action) => {
    const icon = DATA_ACTIONS[action.id];
    if (icon === undefined) return [];
    return [
      {
        label: actionLabel(action.id, ctx.messages),
        id: action.id,
        icon,
        enabled: action.enabled && !ctx.busy,
        onClick: () => ctx.act.perform(action.id),
      },
    ];
  });
}

function restoreHost(ctx: ViewContext): RestoreViewHost {
  return {
    api: ctx.act.api,
    text: restoreMessages(ctx.state.locale),
    locale: ctx.state.locale,
    pageBusy: ctx.busy,
    rerender: ctx.act.rerender,
    refresh: ctx.act.refresh,
  };
}

export function restoreMenu(ctx: ViewContext): MenuAction[] {
  return restoreMenuActions(restoreHost(ctx));
}

/** 「從備份還原」: the backups of the database in use. Reachable while the database is missing too. */
export function restoreCard(ctx: ViewContext): HTMLElement {
  return restoreSection(restoreHost(ctx));
}

/** 「整理資料庫」: absent until main has told the page about it. */
function maintenanceCard(ctx: ViewContext): HTMLElement | null {
  if (!ctx.state.maintenance) return null;
  return maintenanceSection({
    api: ctx.act.api,
    locale: ctx.state.locale,
    maintenance: ctx.state.maintenance,
    pageBusy: ctx.busy,
    needsRecovery: ctx.state.database.status === "needs-recovery",
    needsMigration: ctx.state.database.status === "needs-migration",
    rerender: ctx.act.rerender,
    refresh: ctx.act.refresh,
  });
}

export function dataPanel(ctx: ViewContext): Node[] {
  const candidates = candidatesCard(ctx);
  const maintenance = maintenanceCard(ctx);
  return [
    pageBar(ctx.messages.tabLabels.data, ctx.messages.moreActions, restoreButtons(restoreHost(ctx)), dataMenu(ctx)),
    databaseCard(ctx),
    ...(maintenance ? [maintenance] : []),
    // The two lists come last: what can grow is below everything that stays.
    ...(candidates ? [candidates] : []),
    restoreCard(ctx),
  ];
}
