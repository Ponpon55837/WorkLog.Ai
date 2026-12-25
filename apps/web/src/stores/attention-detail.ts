import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  AttentionItem,
  KnowledgePageRecord,
  KnowledgeRecord,
  MetadataBackfillPreview,
  MetadataBackfillRequest,
  OutstandingItem,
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
  | { kind: "knowledge"; knowledge: KnowledgeRecord; reportedBy?: SessionDetail }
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
    if (result.outcome !== "knowledge_history" || result.knowledge.status !== "active") return gone;
    const reporter = result.knowledge.review?.sessionId;
    return {
      kind,
      knowledge: result.knowledge,
      ...(reporter ? { reportedBy: await readWork(reporter, signal) } : {}),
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
    if (!result.pageInfo.total) return gone;
    // One item is read like a record: with what the work that left it had to say.
    const [only] = result.pageInfo.total === 1 ? result.items : [];
    return {
      kind,
      items: result.items,
      total: result.pageInfo.total,
      ...(only ? { source: await readWork(only.sourceSessionId, signal) } : {}),
    };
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
    key: () => [
      ...queryKeys.attention.detail,
      target.value?.kind ?? "",
      target.value?.sourceId ?? "",
      target.value?.projectId ?? "",
    ],
    enabled: () => target.value !== null && (!needsRoot.value || Boolean(projectRoot.value)),
    query: async ({ signal }) => {
      try {
        return await read(target.value!, projectRoot.value ?? "", signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return gone;
        throw error;
      }
    },
  });
  const answer = computed(() => (target.value ? query.data.value : undefined));
  const error = computed(() => {
    if (!target.value) return "";
    if (query.error.value) return errorMessage(query.error.value, t("attention.detailFailed"));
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
  }

  return { answer, error, show, retry };
});
