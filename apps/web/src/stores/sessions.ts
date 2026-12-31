import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  AdjacentSessionsResult,
  DeleteSessionResult,
  LinkSessionsResult,
  SessionLinkRecord,
  SessionLinkRelation,
  SessionDetail,
  SessionListResult,
  SaveSessionEditsInput,
  SessionVerificationFilter,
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
import type { SessionListFilter } from "../api/types";
import { errorMessage } from "../utils/format";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { LIST_BATCH, LIST_LIMIT, useGrowingList } from "../composables/useGrowingList";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** One save of the editor. A selection alone is a change: it hides blocks of text the save sends. */
export type SessionEditorSaveInput = SaveSessionEditsInput;

/**
 * What previous and next move through: the Sessions list under the filters the panel was opened from, however much of it
 * is on screen, or a fixed list of ids (Sessions a page shows, a report's sources), which no filter can read again.
 */
/** `lead`: what stands before the Sessions in the same list and is not a Session, while there is any; such a list has no total. */
export type SessionOrigin =
  | { kind: "filter"; filter: SessionListFilter }
  | { kind: "list"; ids: readonly string[]; lead?: { any: () => boolean; back: () => void } };
/** The test results, and beside them the work whose next step is still open: one menu, one choice. */
export const OPEN_NEXT_STEP = "open_next_step";
export type SessionResultFilter = SessionVerificationFilter | typeof OPEN_NEXT_STEP;
type OpenSessionOptions = { origin?: SessionOrigin; failureMessage?: string; evidenceId?: string; preview?: boolean };
/** One request to show an attachment: each selection is a new request, so choosing the same one again shows it again. */
export type EvidenceFocus = { evidenceId: string; request: number };
type ShowOutcome = "shown" | "missing" | "failed" | "superseded";
type SessionLinkInput = { sessionId: string; relatedSessionId: string; relation: SessionLinkRelation };
type EvidenceVoidMutationInput = SetEvidenceVoidInput & { sessionId: string };
type DiagramVoidMutationInput = SetDiagramVoidInput & { sessionId: string };

function resultScope(chosen: SessionResultFilter | ""): Pick<SessionListFilter, "verification" | "openItems"> {
  return chosen === OPEN_NEXT_STEP ? { openItems: "only" } : { verification: chosen || undefined };
}

function chosenResult({ openItems, verification }: SessionListFilter): SessionResultFilter | "" {
  return openItems ? OPEN_NEXT_STEP : (verification ?? "");
}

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
  const origin = ref<SessionOrigin>({ kind: "list", ids: [] });
  let latestShow = 0;
  /** The shown Session was put beside the list without being chosen: it stays out of the address. */
  const previewing = ref(false);
  /** Set when closing put back the list the record was opened from: that is not a new list to read from. */
  const turnedBack = ref(false);
  /** The record that was just closed, for the list to bring its row back into view. */
  const closedFromList = ref("");
  let previewRequest = 0;
  /**
   * The reader closed the panel while the Sessions list beside it was still on its way, so that list is not previewed.
   * Kept here because the close can come before the list page has mounted.
   */
  const previewDeclined = ref(false);
  /** Why the Session the address names is not on show. While it is set, no page shows another record in its place. */
  const refusal = ref("");
  const listActive = ref(false);
  const searchTerm = ref("");
  const appliedSearchTerm = ref("");
  const selectedProjectId = ref("");
  const selectedAgent = ref("");
  const dateFrom = ref("");
  const dateTo = ref("");
  const voidedFilter = ref<SessionVoidedFilter>("exclude");
  const verificationFilter = ref<SessionResultFilter | "">("");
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
      voidedFilter.value !== "exclude" ||
      verificationFilter.value,
    ),
  );
  const dateRangeIsValid = computed(() => !(dateFrom.value && dateTo.value && dateFrom.value > dateTo.value));

  function sessionListScope() {
    return {
      q: appliedSearchTerm.value.trim() || undefined,
      projectId: selectedProjectId.value || undefined,
      agent: selectedAgent.value || undefined,
      voided: voidedFilter.value,
      ...resultScope(verificationFilter.value),
      from: dateFrom.value || undefined,
      to: dateTo.value || undefined,
    };
  }

  const sessionList = useGrowingList<SessionListResult>({
    key: () => [...queryKeys.sessions.list, sessionListScope()],
    enabled: () => listActive.value && dateRangeIsValid.value,
    read: (page, pageSize, signal) => useApi().client.listSessions({ ...sessionListScope(), page, pageSize }, signal),
    join: (pages) => ({ createdKnowledge: Object.assign({}, ...pages.map((page) => page.createdKnowledge)) }),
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
  function adjacentKey(filter: SessionListFilter | null, sessionId: string | null) {
    // Under the list's key, so whatever changes the list reads the neighbors again.
    return [...queryKeys.sessions.list, "adjacent", filter, sessionId];
  }

  const originFilter = computed(() => (origin.value.kind === "filter" ? origin.value.filter : null));
  const adjacentQuery = useQuery<AdjacentSessionsResult>({
    key: () => adjacentKey(originFilter.value, selectedSessionId.value),
    enabled: computed(() => originFilter.value !== null && selectedSessionId.value !== null),
    query: ({ signal }) => {
      const filter = originFilter.value;
      const sessionId = selectedSessionId.value;
      if (!filter || !sessionId) throw new Error("A Session opened from a filtered list must be selected.");
      return useApi().client.getAdjacentSessions(sessionId, filter, signal);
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
        // Any other Session's detail may name this one as what closed its next step.
        queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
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
      // A closed item says the title and the verification of the Session that closed it.
      // So does a decision the user made, whose parts are those items.
      if (input.title || input.workSummary || input.verification) {
        invalidations.push(
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
          queryCache.invalidateQueries({ key: queryKeys.sessionDecisions.list }),
        );
      }
      if (input.workSummary) {
        invalidations.push(queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }));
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
    onSuccess: async (result) => {
      if (result.outcome !== "session_void_updated") return;
      placeSession(result.session);
      await Promise.allSettled([
        // Any other Session's detail may name this one as what closed its next step.
        queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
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
        queryCache.invalidateQueries({ key: queryKeys.sessionDecisions.list }),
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
        queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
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

  const sessions = computed(() => sessionList.data.value?.items ?? []);
  /** Knowledge whose source is each Session listed, by Session ID (the REST list counts it for its page). */
  const sessionsCreatedKnowledge = computed(() => sessionList.data.value?.createdKnowledge ?? {});
  const sessionsLoading = sessionList.loading;
  const sessionsLoaded = computed(() => sessionList.data.value !== undefined);
  /** Names the list the filters ask for, before it is answered: another one starts at its top. */
  const sessionsListId = sessionList.listId;
  /** Null while the list still shows the rows of the one before; consumers comparing against the list use this, not the typed filters. */
  const sessionsAppliedScope = computed(() => {
    if (!sessionList.settled.value) return null;
    const { q, projectId, agent, voided, verification } = sessionListScope();
    return { q: q ?? "", projectId: projectId ?? "", agent: agent ?? "", voided, verification: verification ?? "" };
  });
  // Only a list that never loaded shows the error state; a failed refresh keeps the rows already shown.
  const sessionsError = computed(() =>
    sessionList.error.value && !sessionsLoaded.value
      ? errorMessage(sessionList.error.value, t("sessions.couldNotLoadWorkHistory"))
      : "",
  );
  const agentOptions = computed(() => agentsQuery.data.value ?? []);
  const selectedDetail = computed(() => detailQuery.data.value ?? null);
  /** The selected Session's links: the page its detail embeds, then the pages loaded after it. */
  const selectedLinks = linkPages.items;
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
  /** The shown Session's place in what it was opened from; index -1 when it has none, which stops both moves. */
  const position = computed(() => {
    if (origin.value.kind === "list") {
      const id = selectedDetail.value?.session.id;
      return { index: id ? origin.value.ids.indexOf(id) : -1, total: origin.value.ids.length };
    }
    const adjacent = adjacentQuery.data.value;
    return adjacent?.outcome === "adjacent"
      ? { index: adjacent.position - 1, total: adjacent.total }
      : { index: -1, total: 0 };
  });
  /** The first of the Sessions leads back to what stands before them. */
  const leadsBack = computed(
    () => origin.value.kind === "list" && position.value.index === 0 && Boolean(origin.value.lead?.any()),
  );
  const hasPrevious = computed(() => position.value.index > 0 || leadsBack.value);
  const hasNext = computed(() => position.value.index >= 0 && position.value.index < position.value.total - 1);
  /** Whether the place says anything: Today lists only its newest finished Sessions after the reminders. */
  const placeKnown = computed(() => !(origin.value.kind === "list" && origin.value.lead));
  /** The shown Session is no longer in the filtered list it was opened from (voided, deleted or edited since). */
  const leftFilter = computed(() => {
    const adjacent = originFilter.value ? adjacentQuery.data.value : undefined;
    return adjacent !== undefined && adjacent.outcome !== "adjacent";
  });

  /** The list's filters as an origin: the whole list as it is filtered now. */
  function listFilter(): SessionListFilter {
    return sessionListScope();
  }

  // The list can be refiltered beside an open Session: previous and next follow what it shows now.
  watch(
    () => JSON.stringify(listFilter()),
    () => {
      if (listActive.value && origin.value.kind === "filter") origin.value = { kind: "filter", filter: listFilter() };
    },
  );

  function setSessionsListActive(active: boolean): void {
    // Before the list is shown, so that a length the address gave with a search is kept.
    if (active) appliedSearchTerm.value = searchTerm.value.trim();
    listActive.value = active;
    if (!active) return;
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
    await sessionList.reload();
  }

  function clearSessionFilters(): void {
    searchTerm.value = "";
    selectedProjectId.value = "";
    selectedAgent.value = "";
    dateFrom.value = "";
    dateTo.value = "";
    voidedFilter.value = "exclude";
    verificationFilter.value = "";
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
      (shown) => {
        const next = newest(shown.session, session, (record) => record.writeRevision);
        // The statuses are by place in the list they were read with; a rewritten list waits for the re-read.
        const sameList = String(next.workSummary?.nextSteps) === String(shown.session.workSummary?.nextSteps);
        return { ...shown, session: next, nextStepStatuses: sameList ? shown.nextStepStatuses : undefined };
      },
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
   * Opens a Session from an entry point. The entry names what previous and next move through, or nothing when it opens
   * a single Session; what an earlier entry left is never reused.
   */
  async function openSessionDetail(
    sessionId: string | undefined,
    options: OpenSessionOptions = {},
  ): Promise<ShowOutcome | undefined> {
    if (!sessionId) return;
    return await showSessionDetail(sessionId, { ...options, origin: options.origin ?? { kind: "list", ids: [] } });
  }

  /** Opens a row of the Sessions list: previous and next then cover the whole list as it is filtered now. */
  async function openListedSession(
    sessionId: string,
    options: { preview?: boolean } = {},
  ): Promise<ShowOutcome | undefined> {
    return await openSessionDetail(sessionId, { ...options, origin: { kind: "filter", filter: listFilter() } });
  }

  /** The reader took up the previewed Session: from here it is a chosen one. */
  function commitPreview(): void {
    previewing.value = false;
  }

  /**
   * Loads the Session first and selects it only once it has loaded, together with its origin when one is given, so a
   * Session that cannot open never replaces the shown one, its neighbors or its `?session=` address. Only the latest
   * call selects; closing the panel cancels the one in flight.
   */
  async function showSessionDetail(
    sessionId: string,
    options: OpenSessionOptions & { quietWhenMissing?: boolean } = {},
  ): Promise<ShowOutcome> {
    const request = ++latestShow;
    if (options.preview) previewRequest = request;
    const from = options.origin ?? origin.value;
    const filter = from.kind === "filter" ? from.filter : null;
    try {
      // The neighbors come with the detail, so the panel never shows a Session with the buttons still unknown. Without
      // them the Session still opens; the query asks again.
      const [detail, adjacent] = await Promise.all([
        useApi().client.getSessionDetail(sessionId),
        filter
          ? useApi()
              .client.getAdjacentSessions(sessionId, filter)
              .catch(() => undefined)
          : undefined,
      ]);
      if (request !== latestShow) return "superseded";
      showReading(detail);
      if (adjacent) queryCache.setQueryData(adjacentKey(filter, sessionId), adjacent);
      origin.value = from;
      selectedSessionId.value = sessionId;
      previewing.value = Boolean(options.preview);
      refusal.value = "";
      closedFromList.value = "";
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

  /** Closes the panel and leaves the list as it is: the address no longer names a Session. */
  function dismissSessionDetail(): void {
    latestShow += 1;
    selectedSessionId.value = null;
    previewing.value = false;
    evidenceFocus.value = null;
  }

  /** The list a preview belongs to is gone: the preview shown or still loading goes with it, a chosen Session stays. */
  function dropPreview(): void {
    if (previewing.value) dismissSessionDetail();
    else if (previewRequest === latestShow && previewRequest !== 0) latestShow += 1;
    previewRequest = 0;
  }

  /** The reader closes the panel: the Sessions list then shows the Session read last. */
  function closeSessionDetail(): void {
    const filter = originFilter.value;
    const sessionId = selectedSessionId.value;
    if (globalThis.location?.pathname === "/sessions" && !sessionsAppliedScope.value) previewDeclined.value = true;
    dismissSessionDetail();
    if (filter && sessionId && listActive.value) void showInList(sessionId, filter, latestShow);
  }

  /** What the reader has the list set to, with a search still being typed. */
  function listSettings(): string {
    return JSON.stringify([searchTerm.value, sessionListScope(), sessionList.rows.value]);
  }

  async function showInList(sessionId: string, filter: SessionListFilter, request: number): Promise<void> {
    const settings = listSettings();
    // A failed read leaves the list where it is; a Session that left the filter has no place in it.
    const adjacent = await useApi()
      .client.getAdjacentSessions(sessionId, filter)
      .catch(() => undefined);
    if (request !== latestShow || !listActive.value || adjacent?.outcome !== "adjacent") return;
    // The reader asked for more rows or changed a filter while the position was read: that is the newer wish.
    if (listSettings() !== settings) return;
    const { rows } = sessionList;
    if (JSON.stringify(sessionListScope()) !== JSON.stringify(filter)) {
      turnedBack.value = true;
      searchTerm.value = appliedSearchTerm.value = filter.q ?? "";
      selectedProjectId.value = filter.projectId ?? "";
      selectedAgent.value = filter.agent ?? "";
      dateFrom.value = filter.from ?? "";
      dateTo.value = filter.to ?? "";
      voidedFilter.value = filter.voided ?? "exclude";
      verificationFilter.value = chosenResult(filter);
    }
    // A Session past the longest list stays out of it: the list is left at the length it has.
    const needed = Math.ceil(adjacent.position / LIST_BATCH) * LIST_BATCH;
    if (needed > rows.value && needed <= LIST_LIMIT) rows.value = needed;
    closedFromList.value = sessionId;
  }

  function openAdjacentSession(step: 1 | -1): void {
    const fromId = selectedDetail.value?.session.id;
    if (!fromId) return;
    if (originFilter.value) void stepThroughFilter(originFilter.value, fromId, step);
    else void stepThroughList(fromId, step);
  }

  /**
   * The neighbor is read when the move is asked for, so it is the one the list has now. A move asked for again before
   * it is shown supersedes this one and starts from the same Session, so no Session is stepped over.
   */
  async function stepThroughFilter(filter: SessionListFilter, fromId: string, step: 1 | -1): Promise<void> {
    const request = ++latestShow;
    try {
      const adjacent = await useApi().client.getAdjacentSessions(fromId, filter);
      if (request !== latestShow) return;
      queryCache.setQueryData(adjacentKey(filter, fromId), adjacent);
      if (adjacent.outcome !== "adjacent") return;
      const nextId = step === 1 ? adjacent.nextId : adjacent.previousId;
      if (nextId) await showSessionDetail(nextId);
    } catch (error) {
      if (request === latestShow)
        useToast().showToast(errorMessage(error, t("session.couldNotLoadSessionDetails")), "danger");
    }
  }

  /**
   * The list is the one the entry showed when it opened the panel; a Session deleted since then (here, in another tab
   * or by an Agent) is dropped from it when previous or next reaches it, and the move goes on in the same direction.
   */
  async function stepThroughList(fromId: string, step: 1 | -1): Promise<void> {
    if (origin.value.kind !== "list") return;
    const { ids } = origin.value;
    const index = ids.indexOf(fromId);
    const nextId = index >= 0 ? ids[index + step] : undefined;
    if (index === 0 && step === -1 && origin.value.lead?.any()) return origin.value.lead.back();
    if (!nextId || (await showSessionDetail(nextId, { quietWhenMissing: true })) !== "missing") return;
    origin.value = { ...origin.value, ids: ids.filter((id) => id !== nextId) };
    await stepThroughList(fromId, step);
  }

  return {
    sessions,
    sessionsCreatedKnowledge,
    sessionsLoading,
    sessionsLoaded,
    sessionsListId,
    sessionsAppliedScope,
    sessionsError,
    linkCandidates,
    linkCandidatesLoading,
    linkCandidatesError,
    searchTerm,
    selectedProjectId,
    selectedAgent,
    agentOptions,
    sessionRows: sessionList.rows,
    sessionsFoot: sessionList.foot,
    loadMoreSessions: sessionList.loadMore,
    closedFromList,
    dateFrom,
    dateTo,
    voidedFilter,
    verificationFilter,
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
    hasPrevious,
    hasNext,
    placeKnown,
    leftFilter,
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
    openListedSession,
    previewing,
    turnedBack,
    previewDeclined,
    refusal,
    commitPreview,
    dropPreview,
    dismissSessionDetail,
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
