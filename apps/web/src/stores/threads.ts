import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import type {
  SessionDetail,
  ThreadListResult,
  ThreadMember,
  ThreadOwedThing,
  ThreadResult,
  ThreadSummary,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { nextCursorOf, useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { useGraphStore } from "./graph";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** One fold the person opened, and how many of its pages they asked for: a reload reads the same pages again. */
export interface OpenFold {
  after: string;
  before: string;
  pages: number;
}

export interface FoldMembers {
  items: ThreadMember[];
  hasMore: boolean;
}

type ThreadsPage = Extract<ThreadListResult, { outcome: "threads_page" }>;

interface ThreadAnswer {
  result: ThreadResult;
  /** What the thread owes, as many pages of it as were asked for. */
  owed: ThreadOwedThing[];
  owedHasMore: boolean;
}

export function foldKey(fold: { after: string; before: string }): string {
  return `${fold.after}>${fold.before}`;
}

export const useThreadsStore = defineStore("threads", () => {
  const graphStore = useGraphStore();
  const active = ref(false);
  // A search already in the address is the list's from the start: it is not a new search that drops the thread.
  const search = ref(graphStore.graphSearch.trim());
  /** The thread the person opened, by its first Session: the one member a later link rarely moves. */
  const openedId = ref("");
  const memberId = ref("");
  /** The person chose the thread or the record: the address then names them. */
  const chosen = ref(false);
  /** Why the named record is not on show; while it is set, no other record stands in for it. */
  const refusal = ref("");
  const owedPages = ref(1);
  const openFolds = ref<OpenFold[]>([]);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const listKey = () => [...queryKeys.views.threads, "list", graphStore.graphProjectId || "all", search.value];
  const listInput = (cursor?: string) => ({
    projectId: graphStore.graphProjectId || undefined,
    q: search.value || undefined,
    cursor,
  });
  const listQuery = useQuery({
    key: listKey,
    enabled: () => active.value,
    refetchOnMount: "always",
    query: async ({ signal }): Promise<ThreadsPage> => {
      const result = await useApi().client.getThreads(listInput(), signal);
      if (result.outcome !== "threads_page") throw new Error(result.reason);
      return result;
    },
  });
  const listPages = useCursorPages<ThreadSummary, ThreadsPage>({
    key: listKey,
    firstPage: () => listQuery.data.value,
    loadPage: async (cursor, signal) => {
      const result = await useApi().client.getThreads(listInput(cursor), signal);
      return result.outcome === "threads_page" ? result : { message: t("threads.listChanged") };
    },
    failureMessage: () => t("threads.couldNotLoadList"),
  });

  const threads = listPages.items;
  /** Every thread the list holds, on the pages not read yet too. */
  const threadTotal = computed(() => listPages.latest.value?.total);
  const linkedThread = computed({
    get: () => (chosen.value ? openedId.value : ""),
    set: (sessionId: string) => {
      if (sessionId) openThread(sessionId);
    },
  });
  const linkedMember = computed({
    get: () => (chosen.value ? memberId.value : ""),
    set: (sessionId: string) => {
      if (sessionId) openMember(sessionId);
    },
  });
  /** The opened thread, else the newest one, which a wide screen reads beside the list. */
  const selectedId = computed(() => openedId.value || threads.value[0]?.startSessionId || "");

  const threadQuery = useQuery<ThreadAnswer>({
    key: () => [...queryKeys.views.threads, "thread", selectedId.value, owedPages.value],
    enabled: () => active.value && Boolean(selectedId.value),
    refetchOnMount: "always",
    placeholderData: (previous) => previous,
    query: async ({ signal }) => {
      const sessionId = selectedId.value;
      const pages = owedPages.value;
      const client = useApi().client;
      const result = await client.getThread(sessionId, signal);
      if (result.outcome !== "thread") return { result, owed: [], owedHasMore: false };
      const owed = [...result.owed.items];
      let cursor = nextCursorOf(result.owed.completeness);
      for (let page = 1; page < pages && cursor; page += 1) {
        const next = await client.getThreadOwed(sessionId, cursor, signal);
        if (next.outcome !== "thread_owed_page") break;
        owed.push(...next.items);
        cursor = nextCursorOf(next.completeness);
      }
      return { result, owed, owedHasMore: Boolean(cursor) };
    },
  });
  /** The answer for the selected thread; while another is on its way, the previous one is not shown as this one. */
  const answer = computed(() => {
    const data = threadQuery.data.value;
    if (!data) return undefined;
    // A link to an earlier record moves the start: the answer read by the old one is still this thread.
    const start = data.result.outcome === "thread" ? data.result.thread.startSessionId : undefined;
    return data.result.sessionId === selectedId.value || start === selectedId.value ? data : undefined;
  });
  const thread = computed<Extract<ThreadResult, { outcome: "thread" }>["thread"] | undefined>(() =>
    answer.value?.result.outcome === "thread" ? answer.value.result.thread : undefined,
  );
  /** The selected Session continues nothing and nothing continues it, or it is gone. */
  const missing = computed(() => Boolean(answer.value) && !thread.value);

  /**
   * The folds the person opened, as the thread lists them now. A Session added to the thread moves a fold's end, so an
   * opened fold is found again by either of the members beside it, and keeps the key it was opened with.
   */
  const shownFolds = computed(() => {
    const rows = thread.value?.rows.filter((row) => row.kind === "fold") ?? [];
    return openFolds.value.flatMap((open) => {
      const row = rows.find((item) => item.afterSessionId === open.after || item.beforeSessionId === open.before);
      return row
        ? [{ openKey: foldKey(open), after: row.afterSessionId, before: row.beforeSessionId, pages: open.pages }]
        : [];
    });
  });
  const foldsQuery = useQuery<Record<string, FoldMembers>>({
    key: () => [...queryKeys.views.threads, "folds", selectedId.value, JSON.stringify(shownFolds.value)],
    enabled: () => active.value && shownFolds.value.length > 0,
    refetchOnMount: "always",
    placeholderData: (previous) => previous,
    query: async ({ signal }) => {
      const sessionId = selectedId.value;
      const client = useApi().client;
      const read = async (fold: (typeof shownFolds.value)[number]): Promise<[string, FoldMembers]> => {
        const items: ThreadMember[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < fold.pages; page += 1) {
          const bounds = { after: fold.after, before: fold.before, cursor };
          const result = await client.getThreadSegment(sessionId, bounds, signal);
          if (result.outcome !== "thread_segment_page") break;
          items.push(...result.items);
          cursor = nextCursorOf(result.completeness);
          if (!cursor) break;
        }
        return [fold.openKey, { items, hasMore: Boolean(cursor) }];
      };
      return Object.fromEntries(await Promise.all(shownFolds.value.map(read)));
    },
  });
  /** What each open fold holds, by the fold row that stands for it now. */
  const folds = computed(() => {
    const members = foldsQuery.data.value ?? {};
    return new Map(
      shownFolds.value.flatMap((fold) => {
        const found = members[fold.openKey];
        return found ? [[foldKey(fold), found] as const] : [];
      }),
    );
  });

  const shownMembers = computed<ThreadMember[]>(() => [
    ...(thread.value?.rows ?? []).filter((row) => row.kind === "session"),
    ...[...folds.value.values()].flatMap((fold) => fold.items),
  ]);

  /** The members the line says something about that the thread only counts: their records hold the words. */
  const notedIds = computed(() =>
    shownMembers.value
      .filter(
        (item) =>
          item.verificationStatus === "failed" ||
          item.rejectedDecisionCount > 0 ||
          item.knowledgeCount > 0 ||
          item.sessionId === thread.value?.latestSessionId,
      )
      .map((item) => item.sessionId),
  );
  const notedQuery = useQuery<SessionDetail[]>({
    key: () => [...queryKeys.views.threads, "noted", ...notedIds.value],
    enabled: () => active.value && notedIds.value.length > 0,
    refetchOnMount: "always",
    placeholderData: (previous) => previous,
    query: ({ signal }) => Promise.all(notedIds.value.map((id) => useApi().client.getSessionDetail(id, signal))),
  });
  const noted = computed(() => new Map((notedQuery.data.value ?? []).map((detail) => [detail.session.id, detail])));

  /** The member read beside the line: the one the person chose, or where the thread stopped when none was. */
  const selectedMember = computed<ThreadMember | undefined>(() => {
    if (refusal.value) return undefined;
    const id = memberId.value || thread.value?.latestSessionId;
    return shownMembers.value.find((item) => item.sessionId === id);
  });
  const selectedMemberId = computed(() => selectedMember.value?.sessionId ?? "");

  const memberQuery = useQuery<SessionDetail>({
    key: () => [...queryKeys.views.threads, "member", selectedMemberId.value],
    enabled: () => active.value && Boolean(selectedMemberId.value) && !notedIds.value.includes(selectedMemberId.value),
    placeholderData: (previous) => previous,
    query: ({ signal }) => useApi().client.getSessionDetail(selectedMemberId.value, signal),
  });
  /** A record the line already read for its words is not read again. */
  const member = computed(
    () =>
      noted.value.get(selectedMemberId.value) ??
      (memberQuery.data.value?.session.id === selectedMemberId.value ? memberQuery.data.value : undefined),
  );

  const listReadToEnd = computed(
    () =>
      listQuery.data.value !== undefined && !listPages.hasMore.value && graphStore.graphSearch.trim() === search.value,
  );
  const listError = computed(() =>
    listQuery.error.value ? errorMessage(listQuery.error.value, t("threads.couldNotLoadList")) : listPages.error.value,
  );
  const threadError = computed(() => {
    const failure = threadQuery.error.value ?? foldsQuery.error.value;
    return failure ? errorMessage(failure, t("threads.couldNotLoadThread")) : "";
  });
  const memberError = computed(() => {
    const failure = notedIds.value.includes(selectedMemberId.value) ? notedQuery.error.value : memberQuery.error.value;
    return failure ? errorMessage(failure, t("threads.couldNotLoadMember")) : "";
  });

  function setActive(value: boolean): void {
    active.value = value;
  }

  function resetThreadView(): void {
    refusal.value = "";
    memberId.value = "";
    owedPages.value = 1;
    openFolds.value = [];
  }

  function openThread(sessionId: string): void {
    if (sessionId !== openedId.value) resetThreadView();
    openedId.value = sessionId;
    chosen.value = true;
  }

  function selectMember(sessionId: string): void {
    refusal.value = "";
    memberId.value = sessionId;
    chosen.value = true;
  }

  /** Reads the folds of the open thread until the record is found, and leaves that one open; false when none holds it. */
  async function reveal(sessionId: string): Promise<boolean> {
    const threadId = selectedId.value;
    const client = useApi().client;
    for (const row of thread.value?.rows ?? []) {
      if (row.kind !== "fold") continue;
      const bounds = { after: row.afterSessionId, before: row.beforeSessionId };
      let cursor: string | undefined;
      let pages = 0;
      do {
        const result = await client.getThreadSegment(threadId, { ...bounds, cursor });
        if (selectedId.value !== threadId) return true;
        if (result.outcome !== "thread_segment_page") throw new Error("The fold moved while it was read.");
        pages += 1;
        if (result.items.some((item) => item.sessionId === sessionId)) {
          const open = shownFolds.value.find((fold) => fold.after === bounds.after && fold.before === bounds.before);
          openFolds.value = [
            ...openFolds.value.filter((fold) => foldKey(fold) !== open?.openKey),
            { ...bounds, pages: Math.max(pages, open?.pages ?? 0) },
          ];
          return true;
        }
        cursor = nextCursorOf(result.completeness);
      } while (cursor);
    }
    return false;
  }

  /** Brings the chosen record onto the line, or says why it cannot be shown. */
  async function seekMember(): Promise<void> {
    const sessionId = memberId.value;
    if (!thread.value || !sessionId || shownMembers.value.some((item) => item.sessionId === sessionId)) return;
    let reason = "";
    try {
      if (!(await reveal(sessionId))) reason = t("threads.memberNotInThread");
    } catch (error) {
      reason = errorMessage(error, t("threads.couldNotLoadMember"));
    }
    if (!reason || memberId.value !== sessionId) return;
    refusal.value = reason;
    memberId.value = "";
  }

  /** Chooses a record of the open thread by name, opening the fold it is in. */
  function openMember(sessionId: string): void {
    selectMember(sessionId);
    void seekMember();
  }

  function loadMoreOwed(): void {
    owedPages.value += 1;
  }

  function toggleFold(after: string, before: string): void {
    const shown = shownFolds.value.find((fold) => fold.after === after && fold.before === before);
    const held = shown ? (folds.value.get(foldKey({ after, before }))?.items ?? []) : [];
    // Folding the record being read away leaves the thread where it stopped.
    if (held.some((item) => item.sessionId === memberId.value)) memberId.value = "";
    openFolds.value = shown
      ? openFolds.value.filter((fold) => foldKey(fold) !== shown.openKey)
      : [...openFolds.value, { after, before, pages: 1 }];
  }

  function loadMoreFold(key: string): void {
    const shown = shownFolds.value.find((fold) => foldKey(fold) === key);
    openFolds.value = openFolds.value.map((fold) =>
      foldKey(fold) === shown?.openKey ? { ...fold, pages: fold.pages + 1 } : fold,
    );
  }

  function reload(): void {
    void listQuery.refetch();
    void threadQuery.refetch();
  }

  // The search box writes every keystroke; the server is asked once the person stops.
  watch(
    () => graphStore.graphSearch,
    (value) => {
      clearTimeout(searchTimer);
      if (!value.trim()) search.value = "";
      else searchTimer = setTimeout(() => (search.value = value.trim()), 300);
    },
    { immediate: true },
  );
  // Another filter or search lists other threads: the newest of them is read, not the one opened before. The default
  // project arriving is not the person changing it.
  watch([() => graphStore.graphProjectId, search], ([project], [previous]) => {
    if (previous === undefined && project !== undefined) return;
    openedId.value = "";
    chosen.value = false;
    resetThreadView();
  });
  // What is on screen stays chosen: a write elsewhere reorders the list and moves where a thread stopped.
  watch(
    () => (openedId.value ? "" : threads.value[0]?.startSessionId),
    (newest) => {
      if (newest) openedId.value = newest;
    },
    { immediate: true },
  );
  watch(
    () => selectedMember.value?.sessionId,
    (id) => {
      if (id && !memberId.value) memberId.value = id;
    },
  );
  // The thread's start moved: the list row and the position are found by the new one, and nothing else changes.
  watch(
    () => thread.value?.startSessionId,
    (start) => {
      if (start && openedId.value && start !== openedId.value) openedId.value = start;
    },
  );
  // The opened start is in no thread any more: the chosen record finds the one it is in now.
  watch(missing, (gone) => {
    if (gone && memberId.value && memberId.value !== openedId.value) openedId.value = memberId.value;
  });
  // The chosen record may be inside a fold, or a write elsewhere has just put it in one.
  watch(thread, () => void seekMember());

  return {
    threads,
    threadTotal,
    selectedId,
    linkedThread,
    linkedMember,
    selectedMember,
    selectedMemberId,
    thread,
    owed: computed(() => answer.value?.owed ?? []),
    owedHasMore: computed(() => answer.value?.owedHasMore ?? false),
    missing,
    refusal,
    folds,
    noted,
    member,
    listReadToEnd,
    listLoading: computed(() => listQuery.isLoading.value),
    listHasMore: listPages.hasMore,
    listLoadingMore: listPages.loading,
    threadLoading: computed(() => threadQuery.isLoading.value),
    listError,
    threadError,
    memberError,
    setActive,
    openThread,
    selectMember,
    openMember,
    loadMoreList: listPages.loadMore,
    loadMoreOwed,
    toggleFold,
    loadMoreFold,
    reload,
  };
});
