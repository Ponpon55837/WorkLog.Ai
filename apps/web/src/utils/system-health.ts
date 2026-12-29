import type { SystemStatus } from "@work-intelligence/core";
import { t } from "../i18n";
import {
  agentConnectionGroups,
  agentSeenLeaseNoteKey,
  databaseInspectionStatus,
  desktopLoginItemStatusVisual,
  mcpRuntimeStatusVisual,
  userServiceStatusVisual,
  type StatusVisual,
} from "./status";

/** The collapsed sections of System status, in their normal order. */
export const HEALTH_FOLDS = ["autostart", "files", "maintenance", "connections"] as const;
export type HealthFold = (typeof HEALTH_FOLDS)[number];

export type HealthProblem = {
  key: string;
  text: string;
  detail?: string;
  /** The section that shows it. */
  fold?: HealthFold;
  /** The management page that deals with it. */
  link?: "backup" | "agents";
};

const STORAGE_RISK_TITLES = {
  network: "systemStatus.storageRiskNetwork",
  removable: "systemStatus.storageRiskRemovable",
  "cloud-sync": "systemStatus.storageRiskCloudSync",
  "hard-link": "systemStatus.storageRiskHardLink",
} as const;

export function agentIssueCount(status: SystemStatus): number {
  return agentConnectionGroups(status.agents).reduce(
    (count, group) => count + group.rows.filter((row) => !row.ok).length,
    0,
  );
}

/** A status label coloured as a warning or a failure means someone has to look. */
function needsAttention(visual: StatusVisual): boolean {
  return visual.tone === "attention" || visual.tone === "danger";
}

/** One problem for the SQLite version, whatever it affects: the graver effect names it, and both are explained. */
function sqliteProblems({ version, walResetFixed, searchRankingDrifts }: SystemStatus["sqlite"]): HealthProblem[] {
  const drift = searchRankingDrifts ? [t("systemStatus.sqliteRankingBody", { version })] : [];
  if (!walResetFixed) {
    const detail = [t("systemStatus.sqliteWalResetBody", { version }), ...drift].join(" ");
    return [{ key: "sqlite", text: t("systemStatus.sqliteWalResetTitle"), detail }];
  }
  return drift.map((detail) => ({ key: "sqlite", text: t("systemStatus.sqliteRankingTitle"), detail }));
}

function databaseProblems(status: SystemStatus): HealthProblem[] {
  const { database, sqlite } = status;
  const problems: HealthProblem[] = sqliteProblems(sqlite);
  const inspection = databaseInspectionStatus[database.state];
  if (needsAttention(inspection)) {
    problems.push({
      key: "database",
      text: t("manage.databaseCheck", { result: inspection.label }),
      fold: "maintenance",
    });
  } else if (database.bytes === null || database.schemaVersion === null) {
    problems.push({ key: "database-unreadable", text: t("manage.databaseUnreadable"), fold: "maintenance" });
  }
  return problems;
}

function storageProblems(status: SystemStatus): HealthProblem[] {
  const storage = status.desktop?.storageRisk;
  if (!storage) return [];
  if (storage.risk === "unknown") {
    return [{ key: "storage", text: t("systemStatus.storageRiskUnknown"), fold: "files" }];
  }
  const body =
    storage.risk === "hard-link" ? t("systemStatus.storageRiskHardLinkBody") : t("systemStatus.storageRiskBody");
  return [
    {
      key: "storage",
      text: t(STORAGE_RISK_TITLES[storage.risk]),
      detail: storage.migrationBlocked ? `${body} ${t("systemStatus.storageRiskMigrationBlocked")}` : body,
      fold: "files",
    },
  ];
}

function connectionProblems(status: SystemStatus): HealthProblem[] {
  const { mcp } = status;
  if (mcp.restartRequired) {
    return [
      {
        key: "mcp",
        text: t("systemStatus.mcpNeedsToReconnect"),
        detail: mcp.message ?? t("systemStatus.theWorkIntelligenceMcpBuild"),
        fold: "connections",
      },
    ];
  }
  if (!mcp.monitoringAvailable) {
    return [
      {
        key: "mcp",
        text: t("systemStatus.cannotConfirmTheMcpBuild"),
        detail: mcp.message ?? t("systemStatus.cannotConfirmTheMcpBuildOnDisk"),
        fold: "connections",
      },
    ];
  }
  const visual = mcpRuntimeStatusVisual(mcp);
  if (!needsAttention(visual)) return [];
  return [{ key: "mcp", text: visual.label, detail: t(agentSeenLeaseNoteKey(mcp)), fold: "connections" }];
}

function backupProblems(status: SystemStatus, firstDay: boolean): HealthProblem[] {
  if (!status.backups.available) return [{ key: "backups", text: t("manage.backupsUnreadable"), link: "backup" }];
  // A database made today has not had a day to back up yet.
  return status.backups.latestAutomatic || firstDay
    ? []
    : [{ key: "backups", text: t("systemStatus.noAutomaticBackupsYet"), link: "backup" }];
}

function maintenanceProblems(status: SystemStatus): HealthProblem[] {
  const { maintenance, database } = status;
  const problems: HealthProblem[] = [];
  if (maintenance && (maintenance.status === "failed" || maintenance.failureCode)) {
    problems.push({ key: "maintenance", text: t("manage.maintenanceFailed"), fold: "maintenance" });
  }
  if (database.reclaimSuggested) {
    problems.push({ key: "reclaim", text: t("manage.reclaimSuggested"), fold: "maintenance" });
  }
  return problems;
}

function autostartProblems(status: SystemStatus): HealthProblem[] {
  const { desktop, userService } = status;
  const visual = desktop?.managed
    ? desktopLoginItemStatusVisual(desktop.loginItem)
    : userServiceStatusVisual(userService);
  const problems: HealthProblem[] = [];
  if (needsAttention(visual)) {
    problems.push({ key: "autostart", text: t("manage.autostartCheck", { result: visual.label }), fold: "autostart" });
  }
  if (desktop?.legacyService) {
    problems.push({ key: "legacy-service", text: t("systemStatus.legacyServiceWarning"), fold: "autostart" });
  }
  return problems;
}

/**
 * Everything in a status reading that is wrong, unreadable or waiting for someone. "All normal" may only be said
 * when this is empty.
 */
export function systemProblems(status: SystemStatus, firstDay = false): HealthProblem[] {
  const agents = agentIssueCount(status);
  return [
    ...databaseProblems(status),
    ...storageProblems(status),
    ...connectionProblems(status),
    ...backupProblems(status, firstDay),
    ...maintenanceProblems(status),
    ...autostartProblems(status),
    ...(agents > 0
      ? [{ key: "agents", text: t("manage.agentIssues", { count: agents }), link: "agents" as const }]
      : []),
  ];
}

/**
 * Whether the database looks less than a day old: every project was added within the last day.
 * The status does not say when the database was made, so the oldest project stands in for it.
 */
export function isFirstDay(projects: readonly { createdAt: string }[], now = Date.now()): boolean {
  return projects.every((project) => {
    const age = now - new Date(project.createdAt).getTime();
    return age >= 0 && age < 86_400_000;
  });
}
