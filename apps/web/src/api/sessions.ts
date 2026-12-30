import type {
  AdjacentSessionsResult,
  RelatedWorkResult,
  DeleteSessionResult,
  LinkSessionsResult,
  SessionLinkPageResult,
  SessionLinkRelation,
  SessionDetail,
  SessionListResult,
  SetDiagramVoidInput,
  SetDiagramVoidResult,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  SessionDeletionImpactResult,
  SessionVoidImpactResult,
  SaveSessionEditsInput,
  SaveSessionEditsResult,
  UpdateSessionSummaryInput,
  UpdateSessionVerificationResult,
  VerificationSummary,
  UpdateSessionSummaryResult,
  UpdateSessionTitleInput,
  UpdateSessionTitleResult,
  UpdateSessionWorkSummaryInput,
  UpdateSessionWorkSummaryResult,
} from "@work-intelligence/core";
import type { SessionListFilter, SessionListRequest } from "./types";
import { appendQuery, type ApiTransport } from "./transport";
import { viewerTimeZone } from "../utils/time-zone";

export interface SessionsApi {
  getRelatedWork(sessionId: string, signal?: AbortSignal): Promise<RelatedWorkResult>;
  listSessions(options?: SessionListRequest, signal?: AbortSignal): Promise<SessionListResult>;
  /** The previous and next Session of one in the list these filters give, and its place there. */
  getAdjacentSessions(
    sessionId: string,
    filter: SessionListFilter,
    signal?: AbortSignal,
  ): Promise<AdjacentSessionsResult>;
  listSessionAgents(signal?: AbortSignal): Promise<string[]>;
  getSessionDetail(sessionId: string, signal?: AbortSignal): Promise<SessionDetail>;
  listSessionLinks(sessionId: string, cursor: string, signal?: AbortSignal): Promise<SessionLinkPageResult>;
  updateSessionVerification(
    sessionId: string,
    verification: VerificationSummary,
    signal?: AbortSignal,
  ): Promise<UpdateSessionVerificationResult>;
  linkSession(
    sessionId: string,
    relatedSessionId: string,
    relation: SessionLinkRelation,
    signal?: AbortSignal,
  ): Promise<LinkSessionsResult>;
  unlinkSession(sessionId: string, relatedSessionId: string, signal?: AbortSignal): Promise<LinkSessionsResult>;
  getSessionVoidImpact(sessionId: string, signal?: AbortSignal): Promise<SessionVoidImpactResult>;
  getSessionDeletionImpact(sessionId: string, signal?: AbortSignal): Promise<SessionDeletionImpactResult>;
  setSessionVoid(input: SetSessionVoidInput, signal?: AbortSignal): Promise<SetSessionVoidResult>;
  setEvidenceVoid(input: SetEvidenceVoidInput, signal?: AbortSignal): Promise<SetEvidenceVoidResult>;
  setDiagramVoid(input: SetDiagramVoidInput, signal?: AbortSignal): Promise<SetDiagramVoidResult>;
  deleteSession(sessionId: string, signal?: AbortSignal): Promise<DeleteSessionResult>;
  /** One save of the editor: every part given is stored, or none is (a refusal is an ApiError with status 409). */
  saveSessionEdits(input: SaveSessionEditsInput, signal?: AbortSignal): Promise<SaveSessionEditsResult>;
  updateSessionTitle(input: UpdateSessionTitleInput, signal?: AbortSignal): Promise<UpdateSessionTitleResult>;
  updateSessionSummary(input: UpdateSessionSummaryInput, signal?: AbortSignal): Promise<UpdateSessionSummaryResult>;
  updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    signal?: AbortSignal,
  ): Promise<UpdateSessionWorkSummaryResult>;
}

function filterQuery(filter: SessionListFilter) {
  return {
    q: filter.q,
    projectId: filter.projectId,
    agent: filter.agent,
    voided: filter.voided === "exclude" ? undefined : filter.voided,
    verification: filter.verification,
    openItems: filter.openItems,
    from: filter.from,
    to: filter.to,
    timeZone: filter.from || filter.to ? viewerTimeZone() : undefined,
  };
}

export function createSessionsApi(client: ApiTransport): SessionsApi {
  return {
    getRelatedWork: (sessionId, signal) =>
      client.request<RelatedWorkResult>(`/api/sessions/${encodeURIComponent(sessionId)}/related`, { signal }),
    listSessions(options: SessionListRequest = {}, signal?: AbortSignal): Promise<SessionListResult> {
      return client.request<SessionListResult>(
        appendQuery("/api/sessions", {
          ...filterQuery(options),
          page: options.page,
          pageSize: options.pageSize === "all" ? 0 : options.pageSize,
        }),
        { signal },
      );
    },

    getAdjacentSessions: (sessionId, filter, signal) =>
      client.request<AdjacentSessionsResult>(
        appendQuery(`/api/sessions/${encodeURIComponent(sessionId)}/adjacent`, filterQuery(filter)),
        { signal },
      ),

    async listSessionAgents(signal?: AbortSignal): Promise<string[]> {
      const result = await client.request<{ agents: string[] }>("/api/sessions/agents", { signal });
      return result.agents;
    },

    getSessionDetail(sessionId: string, signal?: AbortSignal): Promise<SessionDetail> {
      return client.request<SessionDetail>(`/api/sessions/${encodeURIComponent(sessionId)}`, { signal });
    },

    listSessionLinks(sessionId: string, cursor: string, signal?: AbortSignal): Promise<SessionLinkPageResult> {
      return client.request<SessionLinkPageResult>(
        appendQuery(`/api/sessions/${encodeURIComponent(sessionId)}/links`, { cursor }),
        { signal },
      );
    },

    updateSessionVerification(
      sessionId: string,
      verification: VerificationSummary,
      signal?: AbortSignal,
    ): Promise<UpdateSessionVerificationResult> {
      return client.write<UpdateSessionVerificationResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/verification`,
        "PATCH",
        verification,
        signal,
      );
    },

    linkSession(
      sessionId: string,
      relatedSessionId: string,
      relation: SessionLinkRelation,
      signal?: AbortSignal,
    ): Promise<LinkSessionsResult> {
      return client.write<LinkSessionsResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/links`,
        "POST",
        { relatedSessionId, relation },
        signal,
      );
    },

    unlinkSession(sessionId: string, relatedSessionId: string, signal?: AbortSignal): Promise<LinkSessionsResult> {
      return client.write<LinkSessionsResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/links/${encodeURIComponent(relatedSessionId)}`,
        "DELETE",
        {},
        signal,
      );
    },

    getSessionVoidImpact: (sessionId, signal) =>
      client.request<SessionVoidImpactResult>(`/api/sessions/${encodeURIComponent(sessionId)}/void-impact`, { signal }),

    getSessionDeletionImpact: (sessionId, signal) =>
      client.request<SessionDeletionImpactResult>(`/api/sessions/${encodeURIComponent(sessionId)}/deletion-impact`, {
        signal,
      }),

    setSessionVoid(input: SetSessionVoidInput, signal?: AbortSignal): Promise<SetSessionVoidResult> {
      const { sessionId, ...body } = input;
      return client.write<SetSessionVoidResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/void`,
        "PATCH",
        body,
        signal,
      );
    },

    setDiagramVoid(input: SetDiagramVoidInput, signal?: AbortSignal): Promise<SetDiagramVoidResult> {
      const { diagramId, ...body } = input;
      return client.write<SetDiagramVoidResult>(
        `/api/diagrams/${encodeURIComponent(diagramId)}/void`,
        "PATCH",
        body,
        signal,
      );
    },

    setEvidenceVoid(input: SetEvidenceVoidInput, signal?: AbortSignal): Promise<SetEvidenceVoidResult> {
      const { evidenceId, ...body } = input;
      return client.write<SetEvidenceVoidResult>(
        `/api/evidence/${encodeURIComponent(evidenceId)}/void`,
        "PATCH",
        body,
        signal,
      );
    },

    deleteSession(sessionId: string, signal?: AbortSignal): Promise<DeleteSessionResult> {
      return client.write<DeleteSessionResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}`,
        "DELETE",
        { confirm: true },
        signal,
      );
    },

    updateSessionTitle(input: UpdateSessionTitleInput, signal?: AbortSignal): Promise<UpdateSessionTitleResult> {
      const { sessionId, ...body } = input;
      return client.write<UpdateSessionTitleResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/title`,
        "PATCH",
        body,
        signal,
      );
    },

    saveSessionEdits(input: SaveSessionEditsInput, signal?: AbortSignal): Promise<SaveSessionEditsResult> {
      const { sessionId, ...body } = input;
      return client.write<SaveSessionEditsResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/edits`,
        "PUT",
        body,
        signal,
      );
    },

    updateSessionSummary(input: UpdateSessionSummaryInput, signal?: AbortSignal): Promise<UpdateSessionSummaryResult> {
      const { sessionId, ...body } = input;
      return client.write<UpdateSessionSummaryResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/summary`,
        "PATCH",
        body,
        signal,
      );
    },

    updateSessionWorkSummary(
      input: UpdateSessionWorkSummaryInput,
      signal?: AbortSignal,
    ): Promise<UpdateSessionWorkSummaryResult> {
      const { sessionId, ...body } = input;
      return client.write<UpdateSessionWorkSummaryResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/work-summary`,
        "PATCH",
        body,
        signal,
      );
    },
  };
}
