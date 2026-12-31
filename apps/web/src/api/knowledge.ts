import type {
  KnowledgeHistoryResult,
  KnowledgeSearchResult,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeCandidateListResult,
  CancelKnowledgeCandidateRequestResult,
  RequestKnowledgeCandidatesResult,
  UpdateKnowledgeByPersonInput,
  UpdateKnowledgeByPersonResult,
  SetKnowledgeConventionInput,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  SetKnowledgeConventionResult,
  WaitingKnowledgeResult,
  KeepKnowledgeForkInput,
  KeepKnowledgeForkResult,
  KnowledgeForkQueryResult,
} from "@work-intelligence/core";
import type { KnowledgeRequest } from "./types";
import { appendQuery, type ApiTransport } from "./transport";

type CandidatePageOptions = { limit?: number; cursor?: string };

type KnowledgeHistoryOptions = {
  projectRoot: string;
  limit?: number;
  cursor?: string;
};

export interface KnowledgeApi {
  recordKnowledge(input: RecordKnowledgeInput, signal?: AbortSignal): Promise<RecordKnowledgeResult>;
  listKnowledgeCandidates(
    projectRoot?: string,
    signal?: AbortSignal,
    reviewedBy?: "agent",
    page?: CandidatePageOptions,
  ): Promise<KnowledgeCandidateListResult>;
  requestKnowledgeCandidates(projectRoot: string, signal?: AbortSignal): Promise<RequestKnowledgeCandidatesResult>;
  cancelKnowledgeCandidateRequest(
    requestId: string,
    signal?: AbortSignal,
  ): Promise<CancelKnowledgeCandidateRequestResult>;
  decideKnowledgeCandidate(
    input: DecideKnowledgeCandidateInput,
    signal?: AbortSignal,
  ): Promise<DecideKnowledgeCandidateResult>;
  /** Of every tracked project without a `projectId`. */
  getWaitingKnowledge(projectId?: string, signal?: AbortSignal): Promise<WaitingKnowledgeResult>;
  searchKnowledge(options?: KnowledgeRequest, signal?: AbortSignal): Promise<KnowledgeSearchResult>;
  getKnowledgeHistory(
    knowledgeId: string,
    options: KnowledgeHistoryOptions,
    signal?: AbortSignal,
  ): Promise<KnowledgeHistoryResult>;
  updateKnowledge(
    knowledgeId: string,
    input: Omit<UpdateKnowledgeByPersonInput, "knowledgeId">,
    signal?: AbortSignal,
  ): Promise<UpdateKnowledgeByPersonResult>;
  setKnowledgeConvention(
    knowledgeId: string,
    input: Omit<SetKnowledgeConventionInput, "knowledgeId">,
    signal?: AbortSignal,
  ): Promise<SetKnowledgeConventionResult>;
  getKnowledgeFork(knowledgeId: string, projectRoot: string, signal?: AbortSignal): Promise<KnowledgeForkQueryResult>;
  keepKnowledgeFork(
    knowledgeId: string,
    input: Omit<KeepKnowledgeForkInput, "knowledgeId">,
    signal?: AbortSignal,
  ): Promise<KeepKnowledgeForkResult>;
}

export function createKnowledgeApi(client: ApiTransport): KnowledgeApi {
  return {
    recordKnowledge(input: RecordKnowledgeInput, signal?: AbortSignal): Promise<RecordKnowledgeResult> {
      return client.write<RecordKnowledgeResult>("/api/knowledge", "POST", input, signal);
    },

    listKnowledgeCandidates(
      projectRoot?: string,
      signal?: AbortSignal,
      reviewedBy?: "agent",
      page?: CandidatePageOptions,
    ): Promise<KnowledgeCandidateListResult> {
      return client.request<KnowledgeCandidateListResult>(
        appendQuery("/api/knowledge/candidates", { projectRoot, reviewedBy, limit: page?.limit, cursor: page?.cursor }),
        { signal },
      );
    },

    getWaitingKnowledge(projectId?: string, signal?: AbortSignal): Promise<WaitingKnowledgeResult> {
      return client.request<WaitingKnowledgeResult>(appendQuery("/api/knowledge/waiting", { projectId }), { signal });
    },

    requestKnowledgeCandidates(projectRoot: string, signal?: AbortSignal): Promise<RequestKnowledgeCandidatesResult> {
      return client.write<RequestKnowledgeCandidatesResult>(
        "/api/knowledge/candidate-requests",
        "POST",
        { projectRoot },
        signal,
      );
    },

    cancelKnowledgeCandidateRequest(requestId: string, signal?: AbortSignal) {
      return client.write<CancelKnowledgeCandidateRequestResult>(
        `/api/knowledge/candidate-requests/${encodeURIComponent(requestId)}/cancel`,
        "POST",
        {},
        signal,
      );
    },

    decideKnowledgeCandidate(
      input: DecideKnowledgeCandidateInput,
      signal?: AbortSignal,
    ): Promise<DecideKnowledgeCandidateResult> {
      const { candidateId, ...body } = input;
      return client.write<DecideKnowledgeCandidateResult>(
        `/api/knowledge/candidates/${encodeURIComponent(candidateId)}/decision`,
        "POST",
        body,
        signal,
      );
    },

    searchKnowledge(options: KnowledgeRequest = {}, signal?: AbortSignal): Promise<KnowledgeSearchResult> {
      return client.request<KnowledgeSearchResult>(
        appendQuery("/api/knowledge", {
          projectId: options.projectId,
          q: options.q ?? options.query,
          kind: options.kind,
          status: options.status,
          convention: options.convention ? "true" : undefined,
          possiblyStale: options.possiblyStale ? "true" : undefined,
          unreported: options.unreported ? "true" : undefined,
          page: options.page,
          pageSize: options.pageSize === "all" ? 0 : options.pageSize,
          limit: options.limit,
        }),
        { signal },
      );
    },

    getKnowledgeHistory(
      knowledgeId: string,
      options: KnowledgeHistoryOptions,
      signal?: AbortSignal,
    ): Promise<KnowledgeHistoryResult> {
      return client.request<KnowledgeHistoryResult>(
        appendQuery(`/api/knowledge/${encodeURIComponent(knowledgeId)}/history`, options),
        { signal },
      );
    },

    updateKnowledge(
      knowledgeId: string,
      input: Omit<UpdateKnowledgeByPersonInput, "knowledgeId">,
      signal?: AbortSignal,
    ): Promise<UpdateKnowledgeByPersonResult> {
      return client.write<UpdateKnowledgeByPersonResult>(
        `/api/knowledge/${encodeURIComponent(knowledgeId)}`,
        "PATCH",
        { ...input, knowledgeId },
        signal,
      );
    },

    setKnowledgeConvention(
      knowledgeId: string,
      input: Omit<SetKnowledgeConventionInput, "knowledgeId">,
      signal?: AbortSignal,
    ): Promise<SetKnowledgeConventionResult> {
      return client.write<SetKnowledgeConventionResult>(
        `/api/knowledge/${encodeURIComponent(knowledgeId)}/convention`,
        "PUT",
        input,
        signal,
      );
    },

    getKnowledgeFork(
      knowledgeId: string,
      projectRoot: string,
      signal?: AbortSignal,
    ): Promise<KnowledgeForkQueryResult> {
      return client.request<KnowledgeForkQueryResult>(
        appendQuery(`/api/knowledge/${encodeURIComponent(knowledgeId)}/fork`, { projectRoot }),
        { signal },
      );
    },

    keepKnowledgeFork(
      knowledgeId: string,
      input: Omit<KeepKnowledgeForkInput, "knowledgeId">,
      signal?: AbortSignal,
    ): Promise<KeepKnowledgeForkResult> {
      return client.write<KeepKnowledgeForkResult>(
        `/api/knowledge/${encodeURIComponent(knowledgeId)}/fork/keep`,
        "POST",
        input,
        signal,
      );
    },
  };
}
