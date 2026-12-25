import { reportPresentationRoutes } from "./report-presentation.js";
import { agentReviewRoutes } from "./agent-review.js";
import { attentionRoutes } from "./attention.js";
import { agentReadRoutes } from "./agent-reads.js";
import { backfillRoutes } from "./backfill.js";
import { desktopRoutes } from "./desktop.js";
import { insightRoutes } from "./insights.js";
import { outstandingCleanupRoutes } from "./outstanding-cleanup.js";
import { outstandingItemRoutes } from "./outstanding-items.js";
import { knowledgeRoutes } from "./knowledge.js";
import { projectRoutes } from "./projects.js";
import { reportRoutes } from "./reports.js";
import type { Route } from "./router.js";
import { sessionRoutes } from "./sessions.js";
import { systemRoutes } from "./system.js";
import { threadRoutes } from "./threads.js";
import { usageRoutes } from "./usage.js";

export {
  Router,
  type BackgroundStoreOperations,
  type DesktopRouteServices,
  type ProjectDataImportPreviewWithFolderStatus,
  type ProjectDataImportUpload,
  type Route,
  type RouteContext,
  type RouteServices,
} from "./router.js";

export const apiRoutes: readonly Route[] = [
  ...systemRoutes,
  ...desktopRoutes,
  ...attentionRoutes,
  ...reportPresentationRoutes,
  ...reportRoutes,
  ...projectRoutes,
  ...knowledgeRoutes,
  ...insightRoutes,
  ...sessionRoutes,
  ...threadRoutes,
  ...agentReadRoutes,
  ...outstandingItemRoutes,
  ...outstandingCleanupRoutes,
  ...agentReviewRoutes,
  ...backfillRoutes,
  ...usageRoutes,
];
