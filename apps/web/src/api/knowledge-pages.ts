import type {
  DeleteKnowledgePageResult,
  KnowledgePageListResult,
  KnowledgePageSearchResult,
  KnowledgePageVersionCountResult,
  KnowledgePageVersionListResult,
  KnowledgePageVersionResult,
  RequestKnowledgePageUpdateInput,
  RequestKnowledgePageUpdateResult,
  UpdateKnowledgePageInput,
  UpdateKnowledgePageResult,
} from "@work-intelligence/core";
import { appendQuery, type ApiTransport } from "./transport";

export interface KnowledgePagesApi {
  listKnowledgePages(projectRoot?: string, signal?: AbortSignal): Promise<KnowledgePageListResult>;
  searchKnowledgePages(q: string, signal?: AbortSignal): Promise<KnowledgePageSearchResult>;
  requestKnowledgePageUpdate(
    input: RequestKnowledgePageUpdateInput,
    signal?: AbortSignal,
  ): Promise<RequestKnowledgePageUpdateResult>;
  updateKnowledgePage(input: UpdateKnowledgePageInput, signal?: AbortSignal): Promise<UpdateKnowledgePageResult>;
  listKnowledgePageVersions(
    pageId: string,
    page?: { cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<KnowledgePageVersionListResult>;
  getKnowledgePageVersion(pageId: string, versionId: string, signal?: AbortSignal): Promise<KnowledgePageVersionResult>;
  countKnowledgePageVersions(pageId: string, signal?: AbortSignal): Promise<KnowledgePageVersionCountResult>;
  /** `expectedVersionCount` is the number of versions the confirmation named; another number by then is a 409. */
  deleteKnowledgePage(
    pageId: string,
    expectedVersionCount: number,
    signal?: AbortSignal,
  ): Promise<DeleteKnowledgePageResult>;
}

export function createKnowledgePagesApi(client: ApiTransport): KnowledgePagesApi {
  return {
    listKnowledgePages(projectRoot?: string, signal?: AbortSignal) {
      return client.request<KnowledgePageListResult>(appendQuery("/api/knowledge-pages", { projectRoot }), { signal });
    },

    searchKnowledgePages(q: string, signal?: AbortSignal) {
      return client.request<KnowledgePageSearchResult>(appendQuery("/api/knowledge-pages/search", { q }), { signal });
    },

    requestKnowledgePageUpdate(input: RequestKnowledgePageUpdateInput, signal?: AbortSignal) {
      return client.write<RequestKnowledgePageUpdateResult>(
        "/api/knowledge-pages/update-requests",
        "POST",
        input,
        signal,
      );
    },

    updateKnowledgePage(input: UpdateKnowledgePageInput, signal?: AbortSignal) {
      const { pageId, ...body } = input;
      return client.write<UpdateKnowledgePageResult>(
        `/api/knowledge-pages/${encodeURIComponent(pageId)}`,
        "PATCH",
        body,
        signal,
      );
    },

    listKnowledgePageVersions(pageId: string, page: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
      return client.request<KnowledgePageVersionListResult>(
        appendQuery(`/api/knowledge-pages/${encodeURIComponent(pageId)}/versions`, {
          cursor: page.cursor,
          limit: page.limit,
        }),
        { signal },
      );
    },

    getKnowledgePageVersion(pageId: string, versionId: string, signal?: AbortSignal) {
      return client.request<KnowledgePageVersionResult>(
        `/api/knowledge-pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}`,
        { signal },
      );
    },

    countKnowledgePageVersions(pageId: string, signal?: AbortSignal) {
      return client.request<KnowledgePageVersionCountResult>(
        `/api/knowledge-pages/${encodeURIComponent(pageId)}/version-count`,
        { signal },
      );
    },

    deleteKnowledgePage(pageId: string, expectedVersionCount: number, signal?: AbortSignal) {
      return client.write<DeleteKnowledgePageResult>(
        `/api/knowledge-pages/${encodeURIComponent(pageId)}`,
        "DELETE",
        { confirm: true, expectedVersionCount },
        signal,
      );
    },
  };
}
