import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  DeleteSessionResult,
  LinkSessionsResult,
  PageInfo,
  SessionLinkRecord,
  SessionLinkRelation,
  SessionDetail,
  SessionListResult,
  SaveSessionEditsInput,
  SessionVoidedFilter,
  SetDiagramVoidInput,
  SetDiagramVoidResult,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  WorkSessionRecord,
  SetSessionVoidResult,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { errorMessage } from "../utils/format";
import type { ListPageSize } from "../utils/labels";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const emptyPageInfo: PageInfo = {
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 1,
  from: 0,
  to: 0,
  hasPrevious: false,
  hasNext: false,
  truncated: false,
};

/** One save of the editor. A selection alone is a change: it hides blocks of text the save sends. */
export type SessionEditorSaveInput = SaveSessionEditsInput;

type OpenSessionOptions = { sequence?: readonly string[]; failureMessage?: string; evidenceId?: string };
/** One request to show an attachment: each selection is a new request, so choosing the same one again shows it again. */
export type EvidenceFocus = { evidenceId: string; request: number };
type ShowOutcome = "shown" | "missing" | "failed" | "superseded";
type SessionLinkInput = { sessionId: string; relatedSessionId: string; relation: SessionLinkRelation };
type EvidenceVoidMutationInput = SetEvidenceVoidInput & { sessionId: string };
type DiagramVoidMutationInput = SetDiagramVoidInput & { sessionId: string };

function updateFailureMessage(result: { outcome: string; reason?: string }): string {
  return result.outcome === "not_found"
    ? t("session.sessionNotFound")
    : (result.reason ?? t("session.couldNotUpdateTheSession"));
}

export const useSessionsStore = defineStore("sessions", () => {
  const queryCache = useQueryCache();
  const selectedSessionId = ref<string | null>(null);
  const evidenceFocus = ref<EvidenceFocus | null>(null);
  let evidenceFocusRequests = 0;
  const sequence = ref<string[]>([]);
  let latestShow = 0;
  const listActive = ref(false);
  const searchTerm = ref("");
  const appliedSearchTerm = ref("");
  const selectedProjectId = ref("");
  const selectedAgent = ref("");
  const sessionPage = ref(1);
  const sessionPageSize = ref<ListPageSize>(20);
  const dateFrom = ref("");
  const dateTo = ref("");
  const voidedFilter = ref<SessionVoidedFilter>("exclude");
  const linkCandidatesEnabled = ref(false);
  const linkCandidateSourceId = ref("");
  const linkCandidateSearchTerm = ref("");
  const sessionFilterError = ref("");
  const hasSessionFilters = computed(() =>
    Boolean(
      searchTerm.value ||
      selectedProjectId.value ||
      selectedAgent.value ||
      dateFrom.value ||
      dateTo.value ||
      voidedFilter.value !== "exclude",
    ),
  );
  const dateRangeIsValid = computed(() => !(dateFrom.value && dateTo.value && dateFrom.value > dateTo.value));

  function sessionListScope() {
    return {
      q: appliedSearchTerm.value.trim() || undefined,
      projectId: selectedProjectId.value || undefined,
      agent: selectedAgent.value || undefined,
      voided: voidedFilter.value,
      from: dateFrom.value || undefined,
      to: dateTo.value || undefined,
      page: sessionPage.value,
      pageSize: sessionPageSize.value,
    };
  }

  const sessionsQuery = useQuery<SessionListResult>({
    key: () => [...queryKeys.sessions.list, sessionListScope()],
    enabled: computed(() => listActive.value && dateRangeIsValid.value),
    placeholderData: (previousData) => previousData,
    query: ({ signal }) => useApi().client.listSessions(sessionListScope(), signal),
  });
  const agentsQuery = useQuery<string[]>({
    key: () => [...queryKeys.sessions.agents],
    enabled: listActive,
    placeholderData: (previousData) => previousData,
    query: ({ signal }) => useApi().client.listSessionAgents(signal),
  });
  const detailQuery = useQuery({
    key: () => [...queryKeys.sessions.detail, selectedSessionId.value],
    enabled: computed(() => selectedSessionId.value !== null),
    query: ({ signal }): Promise<SessionDetail> => {
      const sessionId = selectedSessionId.value;
      if (!sessionId) throw new Error("A Session must be selected before loading its detail.");
      return useApi().client.getSessionDetail(sessionId, signal);
    },
  });
  const linkPages = useCursorPages<SessionLinkRecord>({
    key: () => [...queryKeys.sessions.detail, selectedSessionId.value, "links"],
    firstPage: () => detailQuery.data.value?.links,
    loadPage: async (cursor, signal) => {
      const sessionId = selectedSessionId.value;
      if (!sessionId) throw new Error("A Session must be selected before loading its links.");
      const page = await useApi().client.listSessionLinks(sessionId, cursor, signal);
      if (page.outcome === "session_links_page") return page;
      return {
        message:
          page.outcome === "invalid_cursor" ? t("knowledge.candidatesChangedReload") : t("session.couldNotLoadLinks"),
      };
    },
    failureMessage: () => t("session.couldNotLoadLinks"),
  });
  const linkCandidatesQuery = useQuery({
    key: () => [
      ...queryKeys.sessions.linkCandidates,
      linkCandidateSourceId.value,
      linkCandidateSearchTerm.value.trim(),
    ],
    enabled: computed(() => linkCandidatesEnabled.value && Boolean(linkCandidateSourceId.value)),
    query: ({ signal }) =>
      useApi().client.listSessions({ q: linkCandidateSearchTerm.value.trim() || undefined, pageSize: 8 }, signal),
  });

  const saveSessionEditsMutation = useMutation({
    mutation: async (input: SessionEditorSaveInput) => {
      // One request, one outcome: a refusal of any part (409) leaves every part as it was.
      const result = await useApi().client.saveSessionEdits(input);
      if (result.outcome !== "session_edits_saved") {
        throw new Error(updateFailureMessage(result));
      }
      return result;
    },
    onSuccess: async (result, input) => {
      placeSession(result.session);
      const invalidations = [
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.list }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
      ];
      if (input.title || input.summary) {
        invalidations.push(
          queryCache.invalidateQueries({ key: queryKeys.dashboard.summary, exact: true }),
          queryCache.invalidateQueries({ key: queryKeys.commandPalette.search, exact: true }),
          queryCache.invalidateQueries({ key: queryKeys.views.graph }),
          queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        );
      }
      if (input.title || input.summary || input.workSummary || input.verification) {
        invalidations.push(queryCache.invalidateQueries({ key: queryKeys.views.reports }));
      }
      if (input.workSummary) {
        invalidations.push(
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }),
        );
      }
      // Refresh failures belong to the reading views; the write above has already succeeded.
      await Promise.allSettled(invalidations);
    },
  });
  const linkSessionsMutation = useMutation({
    mutation: (input: SessionLinkInput) =>
      useApi().client.linkSession(input.sessionId, input.relatedSessionId, input.relation),
    onSuccess: async (result, input) => {
      if (result.outcome !== "session_link_updated") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.relatedSessionId], exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
      ]);
    },
  });
  const unlinkSessionMutation = useMutation({
    mutation: (input: { sessionId: string; relatedSessionId: string }) =>
      useApi().client.unlinkSession(input.sessionId, input.relatedSessionId),
    onSuccess: async (result, input) => {
      if (result.outcome !== "session_link_updated") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.relatedSessionId], exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
      ]);
    },
  });
  const setSessionVoidMutation = useMutation({
    mutation: (input: SetSessionVoidInput) => useApi().client.setSessionVoid(input),
    onSuccess: async (result, input) => {
      if (result.outcome !== "session_void_updated") return;
      placeSession(result.session);
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.list }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.agents, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.linkCandidates }),
        queryCache.invalidateQueries({ key: queryKeys.projects.metadataBackfillView }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.dashboard.summary, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.dashboard.activity }),
        queryCache.invalidateQueries({ key: queryKeys.commandPalette.search, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.views.reports }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }),
      ]);
    },
  });
  const deleteSessionMutation = useMutation({
    mutation: (sessionId: string) => useApi().client.deleteSession(sessionId),
    onSuccess: async (_result, sessionId) => {
      if (selectedSessionId.value === sessionId) selectedSessionId.value = null;
      // The deleted Session can appear anywhere a voided one could; the new snapshot shows up in backups.
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.projects.backups, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.sessionDecisions.list }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.pages }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingCleanup.requests }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingCleanup.proposals }),
        queryCache.invalidateQueries({ key: queryKeys.agentReads.list }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.list }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.agents, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.linkCandidates }),
        queryCache.invalidateQueries({ key: queryKeys.projects.metadataBackfillView }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.dashboard.summary, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.dashboard.activity }),
        queryCache.invalidateQueries({ key: queryKeys.commandPalette.search, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.views.reports }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
        queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }),
      ]);
    },
  });
  const setDiagramVoidMutation = useMutation({
    mutation: ({ sessionId: _sessionId, ...input }: DiagramVoidMutationInput) => useApi().client.setDiagramVoid(input),
    onSuccess: async (result, input) => {
      if (result.outcome !== "diagram_void_updated") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
      ]);
    },
  });
  const setEvidenceVoidMutation = useMutation({
    mutation: ({ sessionId: _sessionId, ...input }: EvidenceVoidMutationInput) =>
      useApi().client.setEvidenceVoid(input),
    onSuccess: async (result, input) => {
      if (result.outcome !== "evidence_void_updated") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.dashboard.summary, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.commandPalette.search, exact: true }),
        queryCache.invalidateQueries({ key: queryKeys.views.reports }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        queryCache.invalidateQueries({ key: queryKeys.sessions.related }),
      ]);
    },
  });

  const sessions = computed(() => sessionsQuery.data.value?.items ?? []);
  /** Knowledge whose source is each Session of the page, by Session ID (the REST list counts it for its page). */
  const sessionsCreatedKnowledge = computed(() => sessionsQuery.data.value?.createdKnowledge ?? {});
  const sessionsLoading = computed(() => sessionsQuery.isLoading.value);
  const sessionsLoaded = computed(() => sessionsQuery.data.value !== undefined);
  /** Null while the list still shows placeholder data; consumers comparing against the list use this, not the typed filters. */
  const sessionsAppliedScope = computed(() => {
    if (sessionsQuery.isPlaceholderData.value || sessionsQuery.data.value === undefined) return null;
    const { q, projectId, agent, voided } = sessionListScope();
    return { q: q ?? "", projectId: projectId ?? "", agent: agent ?? "", voided };
  });
  const sessionsSkippedRecords = computed(() => sessionsQuery.data.value?.searchSkippedRecords ?? 0);
  // Only a list that never loaded shows the error state; a failed refresh keeps the rows already shown.
  const sessionsError = computed(() =>
    sessionsQuery.error.value && !sessionsLoaded.value
      ? errorMessage(sessionsQuery.error.value, t("sessions.couldNotLoadWorkHistory"))
      : "",
  );
  const sessionPageInfo = computed(() => sessionsQuery.data.value?.pageInfo ?? { ...emptyPageInfo, pageSize: 20 });
  const agentOptions = computed(() => agentsQuery.data.value ?? []);
  const selectedDetail = computed(() => detailQuery.data.value ?? null);
  /** The selected Session's links: the page its detail embeds, then the pages loaded after it. */
  const selectedLinks = computed(() => [...(selectedDetail.value?.links.items ?? []), ...linkPages.more.value]);
  const linksHaveMore = linkPages.hasMore;
  const linksCheckedNothing = linkPages.checkedNothing;
  const linksLoading = linkPages.loading;
  const linksError = linkPages.error;
  const linkCandidates = computed(
    () => linkCandidatesQuery.data.value?.items.filter((item) => item.id !== linkCandidateSourceId.value) ?? [],
  );
  const linkCandidatesLoading = computed(() => linkCandidatesQuery.isLoading.value);
  const linkCandidatesError = computed(() =>
    linkCandidatesQuery.error.value
      ? errorMessage(linkCandidatesQuery.error.value, t("session.couldNotSearchSessions"))
      : "",
  );
  const position = computed(() => {
    const id = selectedDetail.value?.session.id;
    const index = id ? sequence.value.indexOf(id) : -1;
    return { index, total: sequence.value.length };
  });

  watch(
    () => (sessionsQuery.isPlaceholderData.value ? undefined : sessionsQuery.data.value?.pageInfo.page),
    (loadedPage) => {
      if (loadedPage !== undefined && sessionPage.value !== loadedPage) {
        sessionPage.value = loadedPage;
      }
    },
  );

  function setSessionsListActive(active: boolean): void {
    listActive.value = active;
    if (!active) return;
    appliedSearchTerm.value = searchTerm.value.trim();
    sessionFilterError.value = dateRangeIsValid.value ? "" : t("session.theStartDateMustBe");
  }

  function loadSessions(): void {
    if (!dateRangeIsValid.value) {
      sessionFilterError.value = t("session.theStartDateMustBe");
      return;
    }
    sessionFilterError.value = "";
    listActive.value = true;
    appliedSearchTerm.value = searchTerm.value.trim();
  }

  /** Asks again after a failed first load; the query key is unchanged, so only an explicit refetch retries it. */
  async function retrySessions(): Promise<void> {
    try {
      await sessionsQuery.refetch(true);
    } catch {
      // The query keeps the error and the view renders it.
    }
  }

  function clearSessionFilters(): void {
    searchTerm.value = "";
    selectedProjectId.value = "";
    selectedAgent.value = "";
    dateFrom.value = "";
    dateTo.value = "";
    voidedFilter.value = "exclude";
  }

  function openLinkCandidates(sourceId: string, searchTerm = ""): void {
    linkCandidateSourceId.value = sourceId;
    linkCandidateSearchTerm.value = searchTerm;
    linkCandidatesEnabled.value = true;
  }

  function searchLinkCandidates(searchTerm: string): void {
    linkCandidateSearchTerm.value = searchTerm;
  }

  function closeLinkCandidates(): void {
    linkCandidatesEnabled.value = false;
    linkCandidateSourceId.value = "";
    linkCandidateSearchTerm.value = "";
  }

  /** The saved answer; its `privateTagWarnings` counts the tags the save stored as text. */
  async function saveSessionEdits(input: SessionEditorSaveInput) {
    return await saveSessionEditsMutation.mutateAsync(input);
  }

  function placeSession(session: WorkSessionRecord): void {
    placeAnswer<SessionDetail>(
      queryCache,
      { key: [...queryKeys.sessions.detail, session.id], exact: true },
      (shown) => ({ ...shown, session: newest(shown.session, session, (record) => record.writeRevision) }),
    );
  }

  /** Shows a reading made outside the detail query; one that began before a save can arrive after it. */
  function showReading(detail: SessionDetail): SessionDetail {
    const key = [...queryKeys.sessions.detail, detail.session.id];
    const shown = newest(
      queryCache.getQueryData<SessionDetail>(key),
      detail,
      (reading) => reading.session.writeRevision,
    );
    queryCache.setQueryData(key, shown);
    return shown;
  }

  /** Reads a Session again and shows that reading wherever its detail is shown. */
  async function reloadSession(sessionId: string): Promise<WorkSessionRecord> {
    return showReading(await useApi().client.getSessionDetail(sessionId)).session;
  }

  async function linkSessions(input: SessionLinkInput): Promise<LinkSessionsResult> {
    return await linkSessionsMutation.mutateAsync(input);
  }

  async function unlinkSessions(input: { sessionId: string; relatedSessionId: string }): Promise<LinkSessionsResult> {
    return await unlinkSessionMutation.mutateAsync(input);
  }

  async function setSessionVoid(input: SetSessionVoidInput): Promise<SetSessionVoidResult> {
    return await setSessionVoidMutation.mutateAsync(input);
  }

  async function deleteSession(sessionId: string): Promise<DeleteSessionResult> {
    return await deleteSessionMutation.mutateAsync(sessionId);
  }

  async function setDiagramVoid(input: DiagramVoidMutationInput): Promise<SetDiagramVoidResult> {
    return await setDiagramVoidMutation.mutateAsync(input);
  }

  async function setEvidenceVoid(input: EvidenceVoidMutationInput): Promise<SetEvidenceVoidResult> {
    return await setEvidenceVoidMutation.mutateAsync(input);
  }

  /**
   * Opens a Session from an entry point. The entry names the ordered list that previous and next move through, or no
   * list when it opens a single Session; a list left by an earlier entry is never reused.
   */
  async function openSessionDetail(
    sessionId: string | undefined,
    options: OpenSessionOptions = {},
  ): Promise<ShowOutcome | undefined> {
    if (!sessionId) return;
    return await showSessionDetail(sessionId, { ...options, sequence: options.sequence ?? [] });
  }

  /**
   * Loads the Session first and selects it only once it has loaded, together with its list when one is given, so a
   * Session that cannot open never replaces the shown one, its list or its `?session=` address. Only the latest call
   * selects; closing the panel cancels the one in flight.
   */
  async function showSessionDetail(
    sessionId: string,
    options: OpenSessionOptions & { quietWhenMissing?: boolean } = {},
  ): Promise<ShowOutcome> {
    const request = ++latestShow;
    try {
      const detail = await useApi().client.getSessionDetail(sessionId);
      if (request !== latestShow) return "superseded";
      showReading(detail);
      if (options.sequence) sequence.value = [...options.sequence];
      selectedSessionId.value = sessionId;
      evidenceFocus.value = options.evidenceId
        ? { evidenceId: options.evidenceId, request: ++evidenceFocusRequests }
        : null;
      return "shown";
    } catch (error) {
      if (request !== latestShow) return "superseded";
      const missing = error instanceof ApiError && error.status === 404;
      if (!(missing && options.quietWhenMissing)) {
        useToast().showToast(
          errorMessage(error, options.failureMessage ?? t("session.couldNotLoadSessionDetails")),
          "danger",
        );
      }
      return missing ? "missing" : "failed";
    }
  }

  function closeSessionDetail(): void {
    latestShow += 1;
    selectedSessionId.value = null;
    evidenceFocus.value = null;
  }

  function openAdjacentSession(step: 1 | -1): void {
    const fromId = selectedDetail.value?.session.id;
    if (fromId) void stepFrom(fromId, step);
  }

  /**
   * The list is the one the entry showed when it opened the panel; a Session deleted since then (here, in another tab
   * or by an Agent) is dropped from it when previous or next reaches it, and the move goes on in the same direction.
   */
  async function stepFrom(fromId: string, step: 1 | -1): Promise<void> {
    const index = sequence.value.indexOf(fromId);
    const nextId = index >= 0 ? sequence.value[index + step] : undefined;
    if (!nextId || (await showSessionDetail(nextId, { quietWhenMissing: true })) !== "missing") return;
    sequence.value = sequence.value.filter((id) => id !== nextId);
    await stepFrom(fromId, step);
  }

  return {
    sessions,
    sessionsCreatedKnowledge,
    sessionsLoading,
    sessionsLoaded,
    sessionsAppliedScope,
    sessionsSkippedRecords,
    sessionsError,
    linkCandidates,
    linkCandidatesLoading,
    linkCandidatesError,
    searchTerm,
    selectedProjectId,
    selectedAgent,
    agentOptions,
    sessionPage,
    sessionPageSize,
    sessionPageInfo,
    dateFrom,
    dateTo,
    voidedFilter,
    sessionFilterError,
    hasSessionFilters,
    selectedDetail,
    evidenceFocus,
    selectedLinks,
    linksHaveMore,
    linksCheckedNothing,
    linksLoading,
    linksError,
    loadMoreLinks: linkPages.loadMore,
    position,
    setSessionsListActive,
    loadSessions,
    retrySessions,
    saveSessionEdits,
    reloadSession,
    clearSessionFilters,
    openLinkCandidates,
    searchLinkCandidates,
    closeLinkCandidates,
    openSessionDetail,
    closeSessionDetail,
    openAdjacentSession,
    linkSessions,
    unlinkSessions,
    setSessionVoid,
    deleteSession,
    setEvidenceVoid,
    setDiagramVoid,
  };
});
