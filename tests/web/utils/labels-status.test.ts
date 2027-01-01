import { describe, expect, it } from "vitest";
import {
  changedFileChangeStatusLabels,
  changedFileSourceLabels,
  databaseBackupKindLabels,
  evidenceKindLabels,
  graphNodeKindLabels,
  knowledgeAuditActionLabels,
  knowledgeKindLabels,
  knowledgeStatusLabels,
  listPageSizeOptions,
  outstandingItemStatusLabels,
  pageSizeToQuery,
  projectDeletionCountLabels,
  reportPeriodNames,
  reportTabOptions,
  sessionLinkDirectionLabels,
  sessionLinkOptions,
  statusLabels,
  voidedFilterOptions,
  workSummarySectionLabels,
} from "../../../apps/web/src/utils/labels.js";
import type { SystemAgentConnections, SystemStatus } from "../../../packages/core/src/index.js";
import {
  agentConnectionGroups,
  agentConnectionStepState,
  onboardingStepStatusVisual,
  agentHookInstallStatus,
  databaseInspectionStatus,
  databaseMaintenanceStatus,
  executionStatusVisual,
  knowledgeKindVisual,
  knowledgeStatusVisual,
  knowledgeTrustVisual,
  metadataGapStatus,
  metadataGapsOf,
  mcpReconnectStatusVisual,
  agentSeenLeaseNoteKey,
  mcpRuntimeNote,
  mcpRuntimeStatusVisual,
  decisionVerdictKind,
  outstandingItemStatusVisual,
  requestStatus,
  rowVerificationVisual,
  trackingStatus,
  verificationOf,
  verificationStatus,
  desktopLoginItemMismatch,
  desktopLoginItemStatusVisual,
  userServiceStatusVisual,
} from "../../../apps/web/src/utils/status.js";
import { t } from "../../../apps/web/src/i18n/index.js";

describe("status and label maps", () => {
  it("exposes the shared project, Knowledge, report, and list labels", () => {
    expect(statusLabels).toMatchObject({
      tracked: t("status.tracked"),
      paused: t("status.paused"),
      ignored: t("status.ignored"),
      unregistered: t("status.unregistered"),
    });
    expect(knowledgeKindLabels).toMatchObject({
      decision: t("status.technicalDecision"),
      pattern: t("status.reusablePattern"),
      gotcha: t("status.gotcha"),
      procedure: t("status.procedure"),
      skill: t("status.skill"),
    });
    expect(knowledgeStatusLabels).toEqual({ active: t("status.active"), archived: t("status.archived") });
    expect(databaseBackupKindLabels.maintenance).toBe(t("labels.beforeDataMaintenance"));
    expect(databaseBackupKindLabels.restore).toBe(t("labels.beforeRestore"));
    expect(Object.keys(projectDeletionCountLabels)).toContain("sessionWorkSummaryUpdates");
    expect(projectDeletionCountLabels.sessionDecisions).toBe(t("labels.sessionDecisions"));
    expect(sessionLinkDirectionLabels).toMatchObject({
      continues: t("labels.continues"),
      continued_by: t("labels.continuedBy"),
      related: t("labels.relatedOption"),
    });
    expect(sessionLinkOptions).toHaveLength(3);
    expect(voidedFilterOptions.map(({ value }) => value)).toEqual(["exclude", "include", "only"]);
    expect(listPageSizeOptions).toHaveLength(5);
    expect(outstandingItemStatusLabels).toEqual({
      pending: t("outstanding.notDone"),
      completed: t("common.completedStatus"),
      not_needed: t("common.noLongerNeeded"),
    });
    expect(pageSizeToQuery("all")).toBe(0);
    expect(pageSizeToQuery(50)).toBe(50);
    expect(reportTabOptions.find(({ id }) => id === "raw")?.shortLabel).toBe(t("labels.rawRecords"));
    expect(workSummarySectionLabels).toHaveLength(5);
    expect(changedFileSourceLabels.worktree).toBe(t("labels.worktree"));
    expect(changedFileChangeStatusLabels.renamed).toBe(t("labels.renamed"));
    expect(reportPeriodNames.custom).toBe(t("reports.periodCustom"));
    expect(evidenceKindLabels.attached).toBe("Attached evidence");
    expect(knowledgeAuditActionLabels.restored).toBe(t("labels.restored"));
    expect(graphNodeKindLabels.file).toBe(t("labels.changedFiles"));
  });

  it("maps domain states to visuals and distinguishes missing from not-run verification", () => {
    expect(databaseInspectionStatus.ok.label).toBe(t("status.healthy"));
    expect(databaseInspectionStatus.unreadable.tone).toBe("danger");
    expect(databaseMaintenanceStatus.running.label).toBe(t("status.running"));
    expect(databaseMaintenanceStatus.completed.label).toBe(t("status.succeeded"));
    expect(databaseMaintenanceStatus.failed.label).toBe(t("common.failed"));
    expect(verificationStatus.in_progress).toMatchObject({ tone: "accent", label: t("common.inProgress") });
    expect(verificationOf({ verification: { status: "in_progress" } })).toBe("in_progress");
    expect(verificationStatus.not_supplied.label).toBe(t("common.notReported"));
    expect(trackingStatus.tracked.label).toBe(t("status.tracked"));
    expect(requestStatus.cancelled.label).toBe(t("common.cancelled"));
    expect(outstandingItemStatusVisual).toMatchObject({
      pending: { tone: "attention", label: t("outstanding.notDone") },
      completed: { tone: "success", label: t("common.completedStatus") },
      not_needed: { tone: "neutral", label: t("common.noLongerNeeded") },
    });
    expect(metadataGapStatus.changed_files.label).toBe(t("status.fileMetadataMissing"));
    expect(knowledgeStatusVisual.archived.label).toBe(t("status.archived"));
    expect(knowledgeTrustVisual.possiblyStale.label).toBe(t("status.possiblyStale"));
    expect(knowledgeKindVisual.gotcha.label).toBe(t("status.gotcha"));
    expect(executionStatusVisual.label).toBe(t("common.completedStatus"));
    expect(verificationOf({})).toBe("not_supplied");
    expect(verificationOf({ verification: { status: "passed" } })).toBe("passed");
    expect(metadataGapsOf({ gaps: ["changed_files", "verification"], verificationStatus: "not_run" })).toEqual([
      "changed_files",
      "verification_not_run",
    ]);
    expect(metadataGapsOf({ gaps: ["verification"], verificationStatus: "not_supplied" })).toEqual([
      "verification_missing",
    ]);
    const unreadable = ["changedFiles", "verification"];
    expect(
      metadataGapsOf({ gaps: ["changed_files", "verification"], verificationStatus: "not_supplied", unreadable }),
    ).toEqual(["changed_files_unreadable", "verification_unreadable"]);
    const row = { verificationStatus: "not_supplied", partiallyVerified: false } as const;
    expect(rowVerificationVisual({ ...row, unreadable }).label).toBe(t("status.unreadable"));
    expect(rowVerificationVisual({ ...row, unreadable: ["changedFiles"] })).toBe(verificationStatus.not_supplied);
    expect(
      mcpRuntimeStatusVisual({
        restartRequired: false,
        monitoringAvailable: false,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "attention", label: t("status.cannotConfirm") });
    expect(
      mcpRuntimeStatusVisual({
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "neutral", label: t("status.noConnectionsToMonitorYet") });
    expect(
      mcpRuntimeStatusVisual({
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
        agentObservedWithoutLease: true,
      }),
    ).toMatchObject({ tone: "attention", label: t("status.agentSeenButNoConnectionRecord") });
    expect(
      mcpReconnectStatusVisual({
        restartRequired: true,
        monitoringAvailable: false,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "attention", label: t("status.reconnectNeeded") });
    expect(
      mcpReconnectStatusVisual({
        restartRequired: false,
        monitoringAvailable: false,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "attention", label: t("status.cannotConfirm") });
    expect(
      mcpReconnectStatusVisual({
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "neutral", label: t("status.noConnectionsToConfirmYet") });
    expect(
      mcpReconnectStatusVisual({
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 1,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
      }),
    ).toMatchObject({ tone: "success", label: t("status.noReconnectNeeded") });
  });

  it("words the MCP connections as the server does in zh-TW", () => {
    const current = {
      restartRequired: false,
      monitoringAvailable: true,
      activeProcesses: 1,
      outdatedProcesses: 0,
      updateAvailableProcesses: 0,
    };
    expect(mcpRuntimeNote({ ...current, monitoringAvailable: false, restartRequired: true })).toBe(
      "無法確認磁碟上的 MCP 建置；請重新連線 MCP 後再繼續。",
    );
    expect(mcpRuntimeNote({ ...current, restartRequired: true })).toBe(
      "磁碟上的 Work Intelligence MCP 建置已更新，請重新連線 MCP。",
    );
    expect(mcpRuntimeNote({ ...current, updateAvailable: true })).toBe(
      "Work Intelligence MCP 有新版可用；目前契約相容，讀寫可照常進行，收尾時提醒重新連線一次即可。",
    );
    expect(mcpRuntimeNote(current)).toBe("所有可監測的 MCP 連線都是目前建置。");
    expect(mcpRuntimeNote({ ...current, activeProcesses: 0 })).toBe("尚無可監測的 MCP 連線。");
  });

  it("maps every login service state and warns when the service is not enabled", () => {
    const serviceStatus = (
      state: SystemStatus["userService"]["state"],
      enabled: SystemStatus["userService"]["enabled"],
    ): SystemStatus["userService"] => ({
      supported: state !== "unsupported",
      state,
      manager: null,
      enabled,
      running: state === "running",
      configPath: null,
      databasePath: "/tmp/work-intelligence.sqlite",
      backupDirectory: "/tmp/backups",
      logPath: "/tmp/server.log",
    });

    expect(userServiceStatusVisual(serviceStatus("running", true))).toMatchObject({
      tone: "success",
      label: t("status.running"),
    });
    expect(userServiceStatusVisual(serviceStatus("running", null))).toMatchObject({
      tone: "success",
      label: t("status.running"),
    });
    expect(userServiceStatusVisual(serviceStatus("running", false))).toMatchObject({
      tone: "attention",
      label: t("status.needsChecking"),
    });
    expect(userServiceStatusVisual(serviceStatus("not_installed", false))).toMatchObject({
      tone: "neutral",
      label: t("status.notInstalled"),
    });
    expect(userServiceStatusVisual(serviceStatus("unsupported", null))).toMatchObject({
      tone: "neutral",
      label: t("status.notSupported"),
    });
    expect(userServiceStatusVisual(serviceStatus("stopped", false))).toMatchObject({
      tone: "neutral",
      label: t("status.disabled"),
    });
    expect(userServiceStatusVisual(serviceStatus("stopped", true))).toMatchObject({
      tone: "attention",
      label: t("status.needsChecking"),
    });
    expect(userServiceStatusVisual(serviceStatus("unavailable", null))).toMatchObject({
      tone: "attention",
      label: t("status.needsChecking"),
    });
  });
});

describe("agentSeenLeaseNoteKey", () => {
  const base = {
    restartRequired: false,
    monitoringAvailable: true,
    activeProcesses: 0,
    outdatedProcesses: 0,
    updateAvailableProcesses: 0,
    agentObservedWithoutLease: true,
  };

  it("names the cause the server found, and falls back to the general note without one", () => {
    const keys = (["lease_unreported", "directory_unwritable", "scope_mismatch", "agent_disconnected"] as const).map(
      (cause) => agentSeenLeaseNoteKey({ ...base, leaseDiagnosis: { cause, backendScopeId: "a".repeat(24) } }),
    );
    expect(new Set(keys).size).toBe(4);
    expect(keys).not.toContain("systemStatus.agentSeenWithoutLeaseNote");
    expect(agentSeenLeaseNoteKey(base)).toBe("systemStatus.agentSeenWithoutLeaseNote");
  });
});

describe("agent connection rows", () => {
  it("groups Agent setup rows per Agent and marks only healthy or deliberately disabled parts as ok", () => {
    const groups = agentConnectionGroups({
      codex: { mcpRegistered: "registered", canonicalSkill: "missing", legacySkill: "stale", hook: "stale" },
      claudeCode: { mcpRegistered: "unknown", skill: "current", hook: "disabled" },
    });

    expect(groups.map((group) => group.agent)).toEqual(["Codex", "Claude Code"]);
    expect(groups[0]?.rows.map((row) => [row.title, row.ok, row.status.label])).toEqual([
      [t("status.mcpRegistration"), true, t("status.registered")],
      [t("status.usageGuide"), false, t("status.notInstalled")],
      [t("status.compatibilitySkill"), false, t("status.updateNeeded")],
      [t("status.globalHook"), false, t("status.updateNeeded")],
    ]);
    expect(groups[1]?.rows.map((row) => [row.title, row.ok])).toEqual([
      [t("status.mcpRegistration"), false],
      [t("status.usageGuide"), true],
      [t("status.globalHook"), true],
    ]);
    expect(agentHookInstallStatus.stale).toMatchObject({ tone: "attention", label: t("status.updateNeeded") });
  });

  it("says each part's state in words, with a second line for a missing guide", () => {
    const [codex, claudeCode] = agentConnectionGroups({
      codex: { mcpRegistered: "direct", canonicalSkill: "missing", legacySkill: "stale", hook: "missing" },
      claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed" },
    });
    const lines = (group: typeof codex) => group?.rows.map((row) => [row.kind, row.text, row.note]);

    expect(lines(codex)).toEqual([
      ["registration", t("status.agentRegisteredDirectly"), undefined],
      ["guide", t("status.agentPartMissing", { part: t("status.usageGuide") }), t("status.agentGuideMissingNote")],
      ["compatibilityGuide", t("status.agentPartStale", { part: t("status.compatibilitySkill") }), undefined],
      ["reminder", t("status.agentPartMissing", { part: t("status.globalHook") }), undefined],
    ]);
    expect(lines(claudeCode)).toEqual([
      ["registration", t("status.registered"), undefined],
      ["guide", t("status.agentPartInstalled", { part: t("status.usageGuide") }), undefined],
      ["reminder", t("status.agentReminderInstalled"), undefined],
    ]);
  });

  it("names who manages a working hook and explains that a checkout's setup keeps working", () => {
    const rowsFor = (hookSource: "app" | "checkout") =>
      agentConnectionGroups({
        codex: {
          mcpRegistered: "registered",
          canonicalSkill: "current",
          legacySkill: "current",
          hook: "installed",
          hookSource,
        },
        claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed", hookSource },
      }).map((group) => group.rows.find((row) => row.title === t("status.globalHook")));

    for (const row of rowsFor("app")) {
      expect(row).toMatchObject({ ok: true, status: { tone: "success", label: t("status.installedByApp") } });
      expect(row?.note).toBeUndefined();
    }
    for (const row of rowsFor("checkout")) {
      expect(row).toMatchObject({
        ok: true,
        status: { tone: "success", label: t("status.installedByCheckout") },
        note: t("status.checkoutHookKeepsWorking"),
      });
    }
    expect(t("status.installedByCheckout")).toBe("已安裝（由 checkout 管理）");
    expect(t("status.installedByApp")).toBe("已安裝（由 App 管理）");
    expect(t("status.checkoutHookKeepsWorking")).toContain("改由桌面 App 管理…");
  });

  it("falls back to the plain hook states when no owner is known or the hook is not working", () => {
    const hookRowOf = (hook: "installed" | "stale" | "missing" | "disabled" | "unknown") =>
      agentConnectionGroups({
        codex: { mcpRegistered: "registered", canonicalSkill: "current", legacySkill: "current", hook },
        claudeCode: { mcpRegistered: "registered", skill: "current", hook, hookSource: null },
      })[0]?.rows.at(-1);

    expect(hookRowOf("installed")).toMatchObject({ ok: true, status: { label: t("status.installed") } });
    expect(hookRowOf("stale")).toMatchObject({ ok: false, status: { label: t("status.updateNeeded") } });
    expect(hookRowOf("missing")).toMatchObject({ ok: false, status: { label: t("status.notInstalled") } });
    expect(hookRowOf("disabled")).toMatchObject({ ok: true, status: { label: t("status.disabled") } });
    expect(hookRowOf("unknown")).toMatchObject({ ok: false, status: { label: t("status.cannotConfirm") } });
    expect(hookRowOf("stale")?.note).toBeUndefined();
  });

  it("flags an MCP entry named work-intelligence whose command is not Work Intelligence", () => {
    const groups = agentConnectionGroups({
      codex: { mcpRegistered: "other", canonicalSkill: "current", legacySkill: "current", hook: "installed" },
      claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed" },
    });
    expect(groups[0]?.rows[0]).toMatchObject({
      ok: false,
      status: { tone: "attention", label: t("status.registeredOther") },
    });
    expect(t("status.registeredOther")).toBe("已登錄，但指令不是 Work Intelligence");
  });

  it("flags an MCP registration that runs the server directly instead of the launcher", () => {
    const groups = agentConnectionGroups({
      codex: { mcpRegistered: "direct", canonicalSkill: "current", legacySkill: "current", hook: "installed" },
      claudeCode: { mcpRegistered: "registered", skill: "current", hook: "installed" },
    });
    expect(groups[0]?.rows[0]).toMatchObject({
      ok: false,
      status: { tone: "attention", label: t("status.directRegistration") },
    });
  });
});

describe("agentConnectionStepState", () => {
  const connections = (codex: string, claudeCode: string): SystemAgentConnections =>
    ({ codex: { mcpRegistered: codex }, claudeCode: { mcpRegistered: claudeCode } }) as SystemAgentConnections;

  it("completes on a registered or direct entry, and is a to-do when nothing is registered", () => {
    expect(agentConnectionStepState(connections("registered", "missing"), false, "")).toBe("complete");
    expect(agentConnectionStepState(connections("missing", "direct"), false, "")).toBe("complete");
    expect(agentConnectionStepState(connections("missing", "missing"), false, "")).toBe("pending");
  });

  it("gives a registration that runs another command its own state, not cannot-confirm", () => {
    expect(agentConnectionStepState(connections("other", "missing"), false, "")).toBe("other");
    expect(agentConnectionStepState(connections("unknown", "other"), false, "")).toBe("other");
    expect(onboardingStepStatusVisual("other").label).toBe(t("status.registeredOther"));
    expect(onboardingStepStatusVisual("other").label).not.toBe(t("status.cannotConfirm"));
  });

  it("stays checking or unknown while the status is not available", () => {
    expect(agentConnectionStepState(null, true, "")).toBe("checking");
    expect(agentConnectionStepState(null, false, "")).toBe("unknown");
    expect(agentConnectionStepState(null, false, "boom")).toBe("unknown");
    expect(agentConnectionStepState(connections("unknown", "missing"), false, "")).toBe("unknown");
  });
});

describe("the desktop App's login item status", () => {
  const item = (
    supported: boolean,
    desired: boolean,
    system: "enabled" | "disabled" | "needs-approval" | "unknown",
  ) => ({ supported, desired, system });

  it("is success or neutral when the choice and the system agree", () => {
    expect(desktopLoginItemStatusVisual(item(true, true, "enabled"))).toMatchObject({ tone: "success" });
    expect(desktopLoginItemStatusVisual(item(true, false, "disabled"))).toMatchObject({ tone: "neutral" });
  });

  it("asks for a look when they differ, for example the entry was turned off in the system", () => {
    expect(desktopLoginItemMismatch(item(true, true, "disabled"))).toBe(true);
    expect(desktopLoginItemMismatch(item(true, true, "needs-approval"))).toBe(true);
    expect(desktopLoginItemMismatch(item(true, false, "enabled"))).toBe(true);
    expect(desktopLoginItemStatusVisual(item(true, true, "disabled"))).toMatchObject({ tone: "attention" });
  });

  it("never claims a state it cannot read", () => {
    expect(desktopLoginItemMismatch(item(true, true, "unknown"))).toBe(false);
    expect(desktopLoginItemStatusVisual(item(true, true, "unknown"))).toMatchObject({ tone: "attention" });
    expect(desktopLoginItemStatusVisual(undefined)).toMatchObject({ tone: "attention" });
    expect(desktopLoginItemStatusVisual(item(false, false, "unknown"))).toMatchObject({ tone: "neutral" });
  });
});

describe("decisionVerdictKind", () => {
  it("shows a rejected decision as overturned, and one still waiting as confirmed", () => {
    expect((["pending", "confirmed", "rejected", "promoted"] as const).map(decisionVerdictKind)).toEqual([
      "confirmed",
      "confirmed",
      "overturned",
      "promoted",
    ]);
  });
});
