import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import type { MessageKey } from "./i18n";

declare module "vue-router" {
  interface RouteMeta {
    title?: MessageKey;
    navLabel?: MessageKey;
  }
}

const routes: RouteRecordRaw[] = [
  { path: "/", redirect: "/dashboard" },
  {
    path: "/dashboard",
    name: "dashboard",
    component: () => import("./views/DashboardView.vue"),
    meta: { title: "nav.workOverview", navLabel: "common.overview" },
  },
  {
    path: "/sessions/:tab?",
    name: "sessions",
    component: () => import("./views/SessionsView.vue"),
    meta: { title: "common.workHistory", navLabel: "common.workHistory" },
  },
  { path: "/worklog", redirect: (to) => ({ path: "/sessions", query: to.query }) },
  {
    path: "/reports/:tab?",
    name: "reports",
    component: () => import("./views/ReportsView.vue"),
    meta: { title: "nav.workReports", navLabel: "nav.workReports" },
  },
  {
    path: "/knowledge/:tab?",
    name: "knowledge",
    component: () => import("./views/KnowledgeView.vue"),
    meta: {
      title: "common.workKnowledge",
      navLabel: "common.workKnowledge",
    },
  },
  {
    path: "/graph/:tab?",
    name: "graph",
    component: () => import("./views/GraphView.vue"),
    meta: {
      title: "nav.workGraph",
      navLabel: "nav.workGraph",
    },
  },
  { path: "/projects/backups", redirect: (to) => ({ path: "/projects/backup", query: to.query, hash: to.hash }) },
  {
    path: "/projects/deletions",
    redirect: (to) => ({ path: "/projects/deletion-audit", query: to.query, hash: to.hash }),
  },
  {
    path: "/projects/:tab?",
    name: "projects",
    component: () => import("./views/ProjectsView.vue"),
    meta: { title: "nav.projects", navLabel: "nav.projects" },
  },
  {
    path: "/system-status",
    name: "system-status",
    component: () => import("./views/SystemStatusView.vue"),
    meta: { title: "nav.systemStatus", navLabel: "nav.systemStatus" },
  },
  {
    path: "/usage",
    name: "usage",
    component: () => import("./views/UsageView.vue"),
    meta: { title: "nav.usage", navLabel: "nav.usage" },
  },
  { path: "/:pathMatch(.*)*", redirect: "/dashboard" },
];

if (import.meta.env.DEV) {
  routes.unshift({
    path: "/__ui",
    name: "ui-showcase",
    component: () => import("./views/UiShowcaseView.vue"),
    meta: { title: "common.uiComponentShowcase" },
  });
}

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});
