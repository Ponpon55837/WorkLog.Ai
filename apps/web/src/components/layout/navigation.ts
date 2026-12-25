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
import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from "vue-router";
import type { NavGroup } from "../../router";
import type { IconComponent } from "../ui/types";
import { translatedOptions } from "../../i18n";

export type NavItem = { name: string; label: string; icon: IconComponent; group: NavGroup; shortcut: string };

export const navItems: readonly NavItem[] = translatedOptions<NavItem, "label">(
  [
    { name: "dashboard", label: "common.overview", icon: PhCalendarCheck, group: "work", shortcut: "g d" },
    { name: "sessions", label: "common.workHistory", icon: PhClockCounterClockwise, group: "work", shortcut: "g s" },
    { name: "outstanding", label: "common.openItems", icon: PhSquare, group: "work", shortcut: "g o" },
    { name: "reports", label: "nav.workReports", icon: PhChartBar, group: "work", shortcut: "g r" },
    { name: "knowledge", label: "common.workKnowledge", icon: PhBookOpen, group: "knowledge", shortcut: "g k" },
    { name: "graph", label: "nav.workGraph", icon: PhTreeStructure, group: "knowledge", shortcut: "g g" },
    { name: "projects", label: "nav.projects", icon: PhFolder, group: "manage", shortcut: "g p" },
    { name: "usage", label: "nav.usage", icon: PhGauge, group: "manage", shortcut: "g u" },
    { name: "system-status", label: "nav.systemStatus", icon: PhPulse, group: "manage", shortcut: "g y" },
  ],
  "label",
);

export function navTarget(item: NavItem): RouteLocationRaw {
  return item.name === "outstanding" ? { name: "sessions", params: { tab: "outstanding" } } : { name: item.name };
}

export function isNavItemActive(item: NavItem, route: RouteLocationNormalizedLoaded): boolean {
  const onOutstanding = route.name === "sessions" && route.params.tab === "outstanding";
  if (item.name === "outstanding") return onOutstanding;
  if (item.name === "sessions") return route.name === "sessions" && !onOutstanding;
  return route.name === item.name;
}

export const navGroups: readonly { id: NavGroup; label: string }[] = translatedOptions<
  { id: NavGroup; label: string },
  "label"
>(
  [
    { id: "work", label: "nav.groupWork" },
    { id: "knowledge", label: "nav.groupKnowledge" },
    { id: "manage", label: "nav.groupManage" },
  ],
  "label",
);
