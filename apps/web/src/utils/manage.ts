import {
  PhArchive,
  PhClockCounterClockwise,
  PhDownloadSimple,
  PhEye,
  PhGauge,
  PhPulse,
  PhRobot,
  PhScan,
  PhSlidersHorizontal,
} from "@phosphor-icons/vue";
import type { LocationQuery, RouteLocationRaw } from "vue-router";
import type { IconComponent } from "../components/ui/types";
import type { MessageKey } from "../i18n";

export type ProjectsTab = "registry" | "backfill" | "import" | "backup" | "deletion-audit";
export type SystemSection = "status" | "agents" | "reads" | "preferences";
/** What the reader of the management pages shows. */
export type ManageSection = ProjectsTab | "usage" | SystemSection;

export type ManageEntry = {
  key: Exclude<ManageSection, "registry">;
  group: "data" | "system";
  title: MessageKey;
  sub: MessageKey;
  icon: IconComponent;
  to: RouteLocationRaw;
};

const projectTabs: readonly string[] = ["registry", "backfill", "import", "backup", "deletion-audit"];
const systemSections: readonly string[] = ["agents", "reads", "preferences"];

export const manageEntries: readonly ManageEntry[] = [
  {
    key: "backup",
    group: "data",
    title: "projects.dataBackup",
    sub: "manage.backupSub",
    icon: PhArchive,
    to: { name: "projects", params: { tab: "backup" } },
  },
  {
    key: "backfill",
    group: "data",
    title: "projects.metadataBackfill",
    sub: "manage.backfillSub",
    icon: PhScan,
    to: { name: "projects", params: { tab: "backfill" } },
  },
  {
    key: "import",
    group: "data",
    title: "projects.handoffImport",
    sub: "manage.importSub",
    icon: PhDownloadSimple,
    to: { name: "projects", params: { tab: "import" } },
  },
  {
    key: "deletion-audit",
    group: "data",
    title: "projects.deletionHistory",
    sub: "manage.deletionSub",
    icon: PhClockCounterClockwise,
    to: { name: "projects", params: { tab: "deletion-audit" } },
  },
  { key: "usage", group: "system", title: "nav.usage", sub: "manage.usageSub", icon: PhGauge, to: { name: "usage" } },
  {
    key: "status",
    group: "system",
    title: "nav.systemStatus",
    sub: "manage.statusSub",
    icon: PhPulse,
    to: { name: "system-status" },
  },
  {
    key: "agents",
    group: "system",
    title: "systemStatus.agentConnections",
    sub: "manage.agentsSub",
    icon: PhRobot,
    to: { name: "system-status", query: { section: "agents" } },
  },
  {
    key: "reads",
    group: "system",
    title: "systemStatus.agentReadsTitle",
    sub: "manage.readsSub",
    icon: PhEye,
    to: { name: "system-status", query: { section: "reads" } },
  },
  {
    key: "preferences",
    group: "system",
    title: "systemStatus.personalPreferences",
    sub: "manage.preferencesSub",
    icon: PhSlidersHorizontal,
    to: { name: "system-status", query: { section: "preferences" } },
  },
];

export function projectsTabOf(param: unknown): ProjectsTab {
  return projectTabs.includes(String(param)) ? (param as ProjectsTab) : "registry";
}

/** An address with read filters and no section is an older link to the reads list. */
export function systemSectionOf(query: LocationQuery): SystemSection {
  const section = String(query.section);
  if (systemSections.includes(section)) return section as SystemSection;
  return Object.keys(query).some((key) => key.startsWith("reads")) ? "reads" : "status";
}
