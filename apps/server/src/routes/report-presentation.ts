import { ReportPresentationError } from "@work-intelligence/storage";
import {
  reportPresentationExportQuerySchema,
  reportPresentationHistoryQuerySchema,
  reportPresentationQuerySchema,
  updateReportPresentationSchema,
} from "@work-intelligence/schema";
import { readJsonObject, sendError } from "../http.js";
import { validatedRoute, type Route } from "./router.js";

const REFUSALS: Record<ReportPresentationError["code"], { status: number; message: string }> = {
  not_found: { status: 404, message: "Report source is unavailable." },
  report_unreadable: { status: 409, message: "The stored report cannot be read." },
  conflict: { status: 409, message: "Report presentation changed. Reload before saving." },
  invalid_input: { status: 400, message: "Invalid report presentation." },
};

function guarded(handler: Route["handler"]): Route["handler"] {
  return async (context) => {
    try {
      await handler(context);
    } catch (error) {
      if (!(error instanceof ReportPresentationError)) throw error;
      const { status, message } = REFUSALS[error.code];
      sendError(context.response, status, message, undefined, error.code);
    }
  };
}
export const reportPresentationRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/reports/summaries/:summaryId/presentation/history",
    handler: guarded(
      validatedRoute(
        reportPresentationHistoryQuerySchema,
        "Invalid report presentation history query.",
        ({ params, url }) => ({ ...Object.fromEntries(url.searchParams), summaryId: params.summaryId }),
        ({ store }, input) => store.listReportPresentationHistory(input),
      ),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/summaries/:summaryId/presentation/export",
    handler: guarded(
      validatedRoute(
        reportPresentationExportQuerySchema,
        "Invalid report presentation export query.",
        ({ params, url }) => ({ ...Object.fromEntries(url.searchParams), summaryId: params.summaryId }),
        ({ store }, input) => store.exportReportPresentation(input),
      ),
    ),
  },
  {
    method: "GET",
    pattern: "/api/reports/summaries/:summaryId/presentation",
    handler: guarded(
      validatedRoute(
        reportPresentationQuerySchema,
        "Invalid report presentation query.",
        ({ params, url }) => ({ ...Object.fromEntries(url.searchParams), summaryId: params.summaryId }),
        ({ store }, input) => store.getReportPresentation(input.summaryId),
      ),
    ),
  },
  {
    method: "PATCH",
    pattern: "/api/reports/summaries/:summaryId/presentation",
    handler: guarded(
      validatedRoute(
        updateReportPresentationSchema,
        "Invalid report presentation payload.",
        async ({ params, request, url }) => ({
          ...Object.fromEntries(url.searchParams),
          ...(await readJsonObject(request)),
          summaryId: params.summaryId,
        }),
        ({ store }, input) => store.updateReportPresentation(input),
      ),
    ),
  },
];
