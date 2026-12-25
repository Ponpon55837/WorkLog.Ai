import {
  PhPulse,
  PhBookOpen,
  PhChartBar,
  PhFolder,
  PhGauge,
  PhCalendarCheck,
  PhTreeStructure,
  PhClockCounterClockwise,
  PhSquare,
} from "@phosphor-icons/vue";
import type { InjectionKey } from "vue";
import type { RouteLocationRaw } from "vue-router";
import type { IconComponent } from "../ui/types";
import { translatedOptions } from "../../i18n";

export type NavItem = { name: string; label: string; icon: IconComponent; shortcut: string };

export const navItems: readonly NavItem[] = translatedOptions<NavItem, "label">(
  [
    { name: "dashboard", label: "common.overview", icon: PhCalendarCheck, shortcut: "g d" },
    { name: "sessions", label: "common.workHistory", icon: PhClockCounterClockwise, shortcut: "g s" },
    { name: "outstanding", label: "common.openItems", icon: PhSquare, shortcut: "g o" },
    { name: "reports", label: "nav.workReports", icon: PhChartBar, shortcut: "g r" },
    { name: "knowledge", label: "common.workKnowledge", icon: PhBookOpen, shortcut: "g k" },
    { name: "graph", label: "nav.workGraph", icon: PhTreeStructure, shortcut: "g g" },
    { name: "projects", label: "nav.projects", icon: PhFolder, shortcut: "g p" },
    { name: "usage", label: "nav.usage", icon: PhGauge, shortcut: "g u" },
    { name: "system-status", label: "nav.systemStatus", icon: PhPulse, shortcut: "g y" },
  ],
  "label",
);

/** The pages that share the management list and are reached through "Manage". */
export const manageRouteNames: readonly string[] = ["projects", "usage", "system-status"];

/** Opens the command palette; a narrow page offers it in its header, away from the navigation. */
export const openSearchKey: InjectionKey<() => void> = Symbol("openSearch");

export function navTarget(item: NavItem): RouteLocationRaw {
  return item.name === "outstanding" ? { name: "sessions", params: { tab: "outstanding" } } : { name: item.name };
}
