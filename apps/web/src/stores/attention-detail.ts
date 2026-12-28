import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  AttentionItem,
  KnowledgePageRecord,
  KnowledgeRecord,
  MetadataBackfillPreview,
  MetadataBackfillRequest,
  OutstandingItem,
  PendingReason,
  ReportSynthesisRequest,
  SessionDetail,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { ApiError } from "../api/transport";
import { errorMessage } from "../utils/format";
import { useProjectsStore } from "./projects";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** What the reader says under a pointer: one record, or one page of records, of the source it points at. */
type AttentionContent =
  | { kind: "decision"; detail: SessionDetail }
  | {
      kind: "knowledge";
      knowledge: KnowledgeRecord;
      /** The later work that put it in doubt, and the work it was saved by. */
      later?: SessionDetail;
      source?: SessionDetail;
      /** Why it is not told yet whether later work put it in doubt. */
      pending?: PendingReason;
    }
  /** What several rules replaced: an archived record, which nobody confirms or rewrites. */
  | { kind: "knowledge_fork"; replaced: KnowledgeRecord }
  | { kind: "knowledge_page"; page: KnowledgePageRecord }
  | { kind: "outstanding"; items: OutstandingItem[]; total: number; source?: SessionDetail }
  | { kind: "synthesis"; request: ReportSynthesisRequest }
  | { kind: "backfill"; request: MetadataBackfillRequest }
  | { kind: "metadata"; preview: MetadataBackfillPreview };

/** `gone`: the source no longer exists or no longer counts; `off`: its project is no longer recorded. */
type AttentionAnswer = AttentionContent | { kind: "gone" } | { kind: "off" };

/** One page of outstanding items; the pointer is one row per project however many it has. */
const OUTSTANDING_PAGE = 10;

const gone = { kind: "gone" } as const;
const off = { kind: "off" } as const;

/** The work behind a sentence; a record that is gone only takes its link away. */
async function readWork(sessionId: string, signal: AbortSignal): Promise<SessionDetail | undefined> {
  try {
    return await useApi().client.getSessionDetail(sessionId, signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

function isOpen(status: string): boolean {
  return status === "pending" || status === "processing" || status === "failed";
}

/** One entry per pointer, shared by the reader and by a list row that reads ahead for its title. */
export function attentionDetailKey(item: AttentionItem | null): string[] {
  const { kind = "", sourceId = "", projectId = "", reason = "" } = item ?? {};
  return [...queryKeys.attention.detail, kind, sourceId, projectId, reason];
}

async function read(item: AttentionItem, projectRoot: string, signal: AbortSignal): Promise<AttentionAnswer> {
  const { client } = useApi();
  const { kind, sourceId, projectId } = item;
  if (kind === "decision") {
    if (!item.sessionId) return gone;
    const detail = await client.getSessionDetail(item.sessionId, signal);
    return { kind, detail };
  }
  if (kind === "knowledge") {
    const result = await client.getKnowledgeHistory(sourceId, { projectRoot, limit: 1 }, signal);
    if (result.outcome === "skipped") return off;
    if (result.outcome !== "knowledge_history") return gone;
    const { knowledge } = result;
    if (item.reason === "forked") return { kind: "knowledge_fork", replaced: knowledge };
    if (knowledge.status !== "active") return gone;
    const laterId = knowledge.review?.sessionId ?? knowledge.possiblyStale?.sessionId;
    const [later, source] = await Promise.all([
      laterId ? readWork(laterId, signal) : undefined,
      knowledge.sessionId && knowledge.sessionId !== laterId ? readWork(knowledge.sessionId, signal) : undefined,
    ]);
    return {
      kind,
      knowledge,
      ...(result.completeness ? { pending: result.completeness.reason } : {}),
      ...(later ? { later } : {}),
      ...(knowledge.sessionId ? { source: knowledge.sessionId === laterId ? later : source } : {}),
    };
  }
  if (kind === "knowledge_page") {
    const result = await client.listKnowledgePages(projectRoot, signal);
    if (result.outcome !== "knowledge_pages") return off;
    const page = result.items.find((candidate) => candidate.id === sourceId);
    return page ? { kind, page } : gone;
  }
  if (kind === "outstanding") {
    const result = await client.listOutstandingItems(
      { projectId, status: "pending", page: 1, pageSize: OUTSTANDING_PAGE },
      signal,
    );
    if (result.outcome !== "outstanding_items") return off;
    return result.pageInfo.total ? { kind, items: result.items, total: result.pageInfo.total } : gone;
  }
  // A request that has been answered or withdrawn is no longer waiting for anyone.
  if (kind === "synthesis") {
    const result = await client.getReportSynthesisRequest(sourceId, signal);
    if (result.outcome === "skipped") return off;
    if (result.outcome !== "report_synthesis_request_detail") return gone;
    return isOpen(result.request.status) ? { kind, request: result.request } : gone;
  }
  if (kind === "backfill") {
    const result = await client.listMetadataBackfillRequests(signal, { requestId: sourceId, projectId });
    if (result.outcome !== "metadata_backfill_requests") return off;
    const request = result.requests.find((candidate) => candidate.id === sourceId);
    return request && isOpen(request.status) ? { kind, request } : gone;
  }
  // Only the counts are read: one item is the smallest page the read serves.
  const preview = await client.previewMetadataBackfill(1, signal, projectRoot);
  if (preview.outcome !== "backfill_preview") return off;
  return preview.totals.needsBackfill ? { kind, preview } : gone;
}

/** `read`, answering a source that is no longer there instead of failing. */
export async function readAttentionDetail(
  item: AttentionItem,
  projectRoot: string,
  signal: AbortSignal,
): Promise<AttentionAnswer> {
  try {
    return await read(item, projectRoot, signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return gone;
    throw error;
  }
}

export const useAttentionDetailStore = defineStore("attention-detail", () => {
  const projectsStore = useProjectsStore();
  const target = ref<AttentionItem | null>(null);
  const projectRoot = computed(
    () => projectsStore.projects.find((project) => project.id === target.value?.projectId)?.rootPath,
  );
  // These kinds are read by the project's folder, which the projects list names.
  const needsRoot = computed(
    () => target.value !== null && ["knowledge", "knowledge_page", "metadata"].includes(target.value.kind),
  );
  // One entry per pointer: an answer that arrives late lands in its own entry, never under another pointer.
  const query = useQuery<AttentionAnswer>({
    key: () => attentionDetailKey(target.value),
    enabled: () => target.value !== null && (!needsRoot.value || Boolean(projectRoot.value)),
    query: ({ signal }) => readAttentionDetail(target.value!, projectRoot.value ?? "", signal),
  });
  const head = computed(() => (target.value ? query.data.value : undefined));
  // One open item is read like a record: with what the work that left it had to say.
  const leftBy = computed(() =>
    head.value?.kind === "outstanding" && head.value.total === 1 ? head.value.items[0]?.sourceSessionId : undefined,
  );
  const workQuery = useQuery<SessionDetail | null>({
    key: () => [...queryKeys.attention.detail, "work", leftBy.value ?? ""],
    enabled: () => Boolean(leftBy.value),
    query: async ({ signal }) => (await readWork(leftBy.value!, signal)) ?? null,
  });
  const answer = computed(() =>
    head.value?.kind === "outstanding" && leftBy.value && workQuery.data.value
      ? { ...head.value, source: workQuery.data.value }
      : head.value,
  );
  const error = computed(() => {
    if (!target.value) return "";
    const failure = query.error.value ?? (leftBy.value ? workQuery.error.value : null);
    if (failure) return errorMessage(failure, t("attention.detailFailed"));
    // Without the project there is no folder to read by.
    return needsRoot.value && projectsStore.initialDataReady && !projectRoot.value ? t("attention.detailFailed") : "";
  });

  /** The pointer on screen; its source is read only while there is one. */
  function show(item: AttentionItem | null): void {
    target.value = item;
  }
  function retry(): void {
    if (needsRoot.value && !projectRoot.value) void projectsStore.loadProjects();
    else void query.refetch();
    if (leftBy.value) void workQuery.refetch();
  }

  return { answer, error, show, retry };
});
