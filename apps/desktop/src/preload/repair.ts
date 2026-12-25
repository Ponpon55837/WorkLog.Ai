// Sandboxed preload (CommonJS): the only module it may require is "electron".
import type { REPAIR_CHANNELS, RepairApi } from "@work-intelligence/desktop-core";
import { contextBridge, ipcRenderer } from "electron";

// A value import would pull desktop-core into the bundle; the type keeps them identical.
const channels: typeof REPAIR_CHANNELS = {
  getState: "repair:get-state",
  retryStart: "repair:retry-start",
  approveMigration: "repair:approve-migration",
  chooseDatabase: "repair:choose-database",
  confirmDatabase: "repair:confirm-database",
  openFolder: "repair:open-folder",
  previewDiagnostics: "repair:preview-diagnostics",
  saveDiagnostics: "repair:save-diagnostics",
  startAnyway: "repair:start-anyway",
  getTab: "app:get-tab",
  rememberTab: "app:remember-tab",
  openSystemSettings: "app:open-system-settings",
  legacyRecheck: "legacy:recheck",
  recoveryAcknowledge: "app:recovery-acknowledge",
  setupGetState: "setup:get-state",
  setupUseDefaults: "setup:use-defaults",
  setupUseSource: "setup:use-source",
  setupChooseFile: "setup:choose-file",
  setupCopyToLocal: "setup:copy-to-local",
  setupUndoUnfinishedChange: "setup:undo-unfinished-change",
  setupLater: "setup:later",
  showView: "app:show-view",
  agentsGetState: "agents:get-state",
  agentsPreview: "agents:preview",
  agentsRemovePreview: "agents:remove-preview",
  agentsApply: "agents:apply",
  agentsDiscard: "agents:discard",
  agentsUndo: "agents:undo",
  agentsSelfTest: "agents:self-test",
  agentsUseCheckoutDatabase: "agents:use-checkout-database",
  legacyDisablePreview: "legacy:disable-preview",
  legacyDisableConfirm: "legacy:disable-confirm",
  legacyStartNow: "legacy:start-now",
  portChange: "port:change",
  copyToLocal: "repair:copy-to-local",
  undoUnfinishedChange: "repair:undo-unfinished-change",
  loginItemSet: "login-item:set",
  languageSet: "language:set",
  maintenanceRun: "maintenance:run",
  backupDirectoryChoose: "backup-directory:choose",
  updateCheck: "update:check",
  updateOpenLink: "update:open-link",
  updateChanged: "update:changed",
  restoreList: "restore:list",
  restorePick: "restore:pick",
  restoreRun: "restore:run",
  restoreToLocal: "restore:to-local",
  restoreCancelCompare: "restore:cancel-compare",
  restoreComparing: "restore:comparing",
  selectTab: "app:select-tab",
};

const api: RepairApi = {
  getState: () => ipcRenderer.invoke(channels.getState),
  retryStart: (operationId) => ipcRenderer.invoke(channels.retryStart, { operationId }),
  approveMigration: (operationId) => ipcRenderer.invoke(channels.approveMigration, { operationId }),
  chooseDatabase: () => ipcRenderer.invoke(channels.chooseDatabase, {}),
  confirmDatabase: (candidateId, allowMigration, acknowledgeStorageRisk) =>
    ipcRenderer.invoke(channels.confirmDatabase, {
      candidateId,
      ...(allowMigration === undefined ? {} : { allowMigration }),
      ...(acknowledgeStorageRisk === undefined ? {} : { acknowledgeStorageRisk }),
    }),
  copyToLocal: (candidateId) =>
    ipcRenderer.invoke(channels.copyToLocal, candidateId === undefined ? {} : { candidateId }),
  undoUnfinishedChange: (candidateId) =>
    ipcRenderer.invoke(channels.undoUnfinishedChange, candidateId === undefined ? {} : { candidateId }),
  openFolder: (target) => ipcRenderer.invoke(channels.openFolder, { target }),
  previewDiagnostics: () => ipcRenderer.invoke(channels.previewDiagnostics, {}),
  saveDiagnostics: (previewId) => ipcRenderer.invoke(channels.saveDiagnostics, { previewId }),
  startAnyway: (operationId) => ipcRenderer.invoke(channels.startAnyway, { operationId }),
  getTab: () => ipcRenderer.invoke(channels.getTab),
  rememberTab: (tab) => ipcRenderer.invoke(channels.rememberTab, { tab }),
  openSystemSettings: (target) => ipcRenderer.invoke(channels.openSystemSettings, { target }),
  legacyRecheck: () => ipcRenderer.invoke(channels.legacyRecheck, {}),
  acknowledgeRecovery: (id) => ipcRenderer.invoke(channels.recoveryAcknowledge, { id }),
  setupGetState: () => ipcRenderer.invoke(channels.setupGetState),
  setupUseDefaults: (launchAtLogin, startAnyway) =>
    ipcRenderer.invoke(channels.setupUseDefaults, {
      launchAtLogin,
      ...(startAnyway === undefined ? {} : { startAnyway }),
    }),
  setupUseSource: (input) =>
    ipcRenderer.invoke(channels.setupUseSource, {
      sourceId: input.sourceId,
      launchAtLogin: input.launchAtLogin,
      ...(input.allowMigration === undefined ? {} : { allowMigration: input.allowMigration }),
      ...(input.acknowledgeStorageRisk === undefined ? {} : { acknowledgeStorageRisk: input.acknowledgeStorageRisk }),
      ...(input.startAnyway === undefined ? {} : { startAnyway: input.startAnyway }),
    }),
  setupChooseFile: () => ipcRenderer.invoke(channels.setupChooseFile, {}),
  setupCopyToLocal: (sourceId, launchAtLogin) =>
    ipcRenderer.invoke(channels.setupCopyToLocal, {
      sourceId,
      ...(launchAtLogin === undefined ? {} : { launchAtLogin }),
    }),
  setupUndoUnfinishedChange: (sourceId) => ipcRenderer.invoke(channels.setupUndoUnfinishedChange, { sourceId }),
  setupLater: () => ipcRenderer.invoke(channels.setupLater, {}),
  showAgents: () => ipcRenderer.invoke(channels.showView, { view: "agents" }),
  agentsGetState: () => ipcRenderer.invoke(channels.agentsGetState),
  agentsPreview: (adopt, agents) =>
    ipcRenderer.invoke(channels.agentsPreview, { adopt, ...(agents ? { agents } : {}) }),
  agentsRemovePreview: () => ipcRenderer.invoke(channels.agentsRemovePreview, {}),
  agentsApply: (previewId, acknowledgeUndiffable) =>
    ipcRenderer.invoke(channels.agentsApply, {
      previewId,
      ...(acknowledgeUndiffable === undefined ? {} : { acknowledgeUndiffable }),
    }),
  agentsDiscard: () => ipcRenderer.invoke(channels.agentsDiscard, {}),
  agentsUndo: () => ipcRenderer.invoke(channels.agentsUndo, {}),
  agentsSelfTest: () => ipcRenderer.invoke(channels.agentsSelfTest, {}),
  agentsUseCheckoutDatabase: (agent) => ipcRenderer.invoke(channels.agentsUseCheckoutDatabase, { agent }),
  legacyDisablePreview: () => ipcRenderer.invoke(channels.legacyDisablePreview, {}),
  legacyDisableConfirm: (previewId, continueWhileBusy) =>
    ipcRenderer.invoke(channels.legacyDisableConfirm, {
      previewId,
      ...(continueWhileBusy === undefined ? {} : { continueWhileBusy }),
    }),
  legacyStartNow: () => ipcRenderer.invoke(channels.legacyStartNow, {}),
  portChange: (port) => ipcRenderer.invoke(channels.portChange, { port }),
  setLaunchAtLogin: (enable) => ipcRenderer.invoke(channels.loginItemSet, { enable }),
  setLanguage: (preference) => ipcRenderer.invoke(channels.languageSet, { preference }),
  chooseBackupDirectory: () => ipcRenderer.invoke(channels.backupDirectoryChoose, {}),
  runMaintenance: (mode) => ipcRenderer.invoke(channels.maintenanceRun, { mode }),
  checkForUpdates: () => ipcRenderer.invoke(channels.updateCheck, {}),
  openUpdateLink: (target) => ipcRenderer.invoke(channels.updateOpenLink, { target }),
  restoreList: () => ipcRenderer.invoke(channels.restoreList, {}),
  restorePick: () => ipcRenderer.invoke(channels.restorePick, {}),
  restoreRun: (backupId) => ipcRenderer.invoke(channels.restoreRun, { backupId }),
  restoreToLocal: (backupId) => ipcRenderer.invoke(channels.restoreToLocal, { backupId }),
  restoreCancelCompare: () => ipcRenderer.invoke(channels.restoreCancelCompare, {}),
  onRestoreComparing: (listener) => {
    ipcRenderer.on(channels.restoreComparing, (_event, active: unknown) => listener(active === true));
  },
  onSelectTab: (listener) => {
    ipcRenderer.on(channels.selectTab, (_event, tab: unknown) => {
      if (typeof tab === "string") listener(tab as Parameters<typeof listener>[0]);
    });
  },
  onUpdateChanged: (listener) => {
    ipcRenderer.on(channels.updateChanged, () => listener());
  },
};

contextBridge.exposeInMainWorld("workIntelligenceRepair", api);
