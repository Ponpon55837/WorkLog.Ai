import { computed, nextTick, reactive, type ComputedRef } from "vue";
import type {
  ReportHeadList,
  ReportListItems,
  ReportListName,
  ReportListPage,
  ReportListResult,
  ReportPage,
} from "@work-intelligence/core";
import type { ReportRequest } from "../api/types";
import { queryKeys } from "../stores/query-keys";
import { errorMessage } from "../utils/format";
import { t } from "../i18n";
import { useApi } from "./useApi";
import { refresh } from "./useAppRefresh";
import { useCursorPages } from "./useCursorPages";
import { useQuery } from "./useStoreQuery";

/** A list of the report on screen, as far as it is read. */
export interface ReportList<Item> {
  readonly items: Item[];
  /** How many the whole period has; 0 before the first answer. */
  readonly total: number;
  readonly loaded: boolean;
  /** Its first page did not hold all of it, so the list says how many are shown. */
  readonly paged: boolean;
  readonly hasMore: boolean;
  /** The next page is being read. */
  readonly loading: boolean;
  readonly error: string;
  loadMore: () => Promise<void>;
}

type ReportListScope = Omit<ReportRequest, "knowledgeCounts" | "locale">;

/** What `useCursorPages` reads on, and how to read the first page again when the data changed under it. */
interface FirstPage<Name extends ReportListName> {
  page: ComputedRef<ReportListPage<Name> | undefined>;
  refresh: () => Promise<unknown>;
  error: () => unknown;
}

/**
 * The lists of the report on screen. Those the report holds the first rows of go on from them; each of the others is
 * read when the chapter that shows it is open. A page read after the data changed is refused by the server: the report
 * is then read again with the list, so the numbers and the rows are of one state, and as many rows as were shown come
 * back (`useCursorPages`).
 */
export function useReportLists(options: {
  scope: () => ReportListScope;
  report: () => ReportPage | null;
  refreshReport: () => Promise<void>;
  risksOpen: () => boolean;
  evidenceOpen: () => boolean;
  evidenceFilter: () => Pick<ReportListScope, "evidenceKind" | "evidenceQuery">;
}) {
  const { scope, report } = options;
  const failure = () => t("reports.couldNotLoadTheWork");

  function readOn<Name extends ReportListName>(
    name: Name,
    listScope: () => ReportListScope,
    first: FirstPage<Name>,
  ): ReportList<ReportListItems[Name]> {
    const pages = useCursorPages<ReportListItems[Name], ReportListPage<Name>>({
      key: () => [...queryKeys.reports.lists, name, listScope()],
      firstPage: () => first.page.value,
      loadPage: async (cursor, signal) => {
        const page = await useApi().client.getReportList(name, { ...listScope(), cursor }, signal);
        if (page.outcome === "report_list") return page;
        if (page.outcome === "invalid_cursor" && page.reason === "data_changed") {
          // The new first page takes over from this request; the message is for one that could not be read.
          await first.refresh();
          await nextTick();
        }
        return { message: failure() };
      },
      failureMessage: failure,
    });
    return reactive({
      items: pages.items,
      total: computed(() => pages.first.value?.total ?? 0),
      loaded: computed(() => pages.first.value !== undefined),
      paged: computed(() => pages.hasMore.value || pages.pages.value.length > 0),
      hasMore: pages.hasMore,
      loading: pages.loading,
      error: computed(() => {
        const failed = first.error();
        return failed ? errorMessage(failed, failure()) : pages.error.value;
      }),
      loadMore: pages.loadMore,
    }) as ReportList<ReportListItems[Name]>;
  }

  /** A list whose first rows and total the report holds. */
  function headList<Name extends ReportHeadList>(
    name: Name,
    rowsOf: (page: ReportPage) => ReportListItems[Name][],
  ): ReportList<ReportListItems[Name]> {
    const page = computed<ReportListPage<Name> | undefined>(() => {
      const current = report();
      if (!current) return undefined;
      const { total, nextCursor } = current.lists[name];
      return {
        outcome: "report_list",
        list: name,
        items: rowsOf(current),
        total,
        completeness: nextCursor ? { state: "partial", reason: "page_limit", nextCursor } : { state: "complete" },
      };
    });
    return readOn(name, scope, { page, refresh: options.refreshReport, error: () => undefined });
  }

  /** A list of its own, read while `open`. */
  function ownList<Name extends ReportListName>(
    name: Name,
    open: () => boolean,
    listScope: () => ReportListScope = scope,
  ): ReportList<ReportListItems[Name]> {
    const key = () => [...queryKeys.reports.lists, name, listScope()];
    const query = useQuery<ReportListResult<Name>>({
      key,
      enabled: () => open() && report() !== null,
      query: ({ signal }) => useApi().client.getReportList(name, listScope(), signal),
    });
    return readOn(name, listScope, {
      page: computed(() => (query.data.value?.outcome === "report_list" ? query.data.value : undefined)),
      refresh: () => Promise.all([options.refreshReport(), refresh({ key: key(), exact: true })]),
      error: () => query.error.value,
    });
  }

  return {
    sessions: headList("sessions", (page) => page.sessions),
    startedEarlier: headList("startedEarlier", (page) => page.spanning.startedEarlier),
    continuedLater: headList("continuedLater", (page) => page.spanning.continuedLater),
    updatedInPeriod: headList("updatedInPeriod", (page) => page.spanning.updatedInPeriod),
    inProgress: headList("inProgress", (page) => page.inProgress.sessions),
    unverified: ownList("unverified", options.risksOpen),
    pendingDecisions: ownList("pendingDecisions", options.risksOpen),
    decidedDecisions: ownList("decidedDecisions", options.risksOpen),
    /** Its rows are Sessions with their evidence; its total counts the pieces of evidence. */
    evidence: ownList("evidence", options.evidenceOpen, () => ({ ...scope(), ...options.evidenceFilter() })),
  };
}

export type ReportLists = ReturnType<typeof useReportLists>;
