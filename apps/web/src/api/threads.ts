import type {
  ThreadListResult,
  ThreadOwedPageResult,
  ThreadResult,
  ThreadSegmentPageResult,
} from "@work-intelligence/core";
import { appendQuery, type ApiTransport } from "./transport";

export interface ThreadsApi {
  getThreads(
    query: { projectId?: string; q?: string; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ThreadListResult>;
  getThread(sessionId: string, signal?: AbortSignal): Promise<ThreadResult>;
  getThreadOwed(sessionId: string, cursor: string, signal?: AbortSignal): Promise<ThreadOwedPageResult>;
  getThreadSegment(
    sessionId: string,
    query: { after: string; before: string; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ThreadSegmentPageResult>;
}

export function createThreadsApi(client: ApiTransport): ThreadsApi {
  const threadPath = (sessionId: string): string => `/api/threads/${encodeURIComponent(sessionId)}`;
  return {
    getThreads(query, signal) {
      return client.request<ThreadListResult>(
        appendQuery("/api/threads", { projectId: query.projectId, q: query.q, cursor: query.cursor }),
        { signal },
      );
    },

    getThread(sessionId, signal) {
      return client.request<ThreadResult>(threadPath(sessionId), { signal });
    },

    getThreadOwed(sessionId, cursor, signal) {
      return client.request<ThreadOwedPageResult>(appendQuery(`${threadPath(sessionId)}/owed`, { cursor }), {
        signal,
      });
    },

    getThreadSegment(sessionId, query, signal) {
      return client.request<ThreadSegmentPageResult>(
        appendQuery(`${threadPath(sessionId)}/segment`, {
          after: query.after,
          before: query.before,
          cursor: query.cursor,
        }),
        { signal },
      );
    },
  };
}
