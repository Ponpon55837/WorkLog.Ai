import type {
  ActivityQuery,
  ActivityResult,
  GraphPathQuery,
  GraphPathResult,
  GraphQuery,
  GraphQueryResult,
  HotspotQuery,
  HotspotResult,
  HotspotSessionsQuery,
  HotspotSessionsResult,
  TimelineQuery,
  TimelineResult,
} from "@work-intelligence/core";
import { appendQuery, type ApiTransport } from "./transport";
import { viewerTimeZone } from "../utils/time-zone";

export interface GraphApi {
  getGraph(options?: GraphQuery, signal?: AbortSignal): Promise<GraphQueryResult>;
  getActivity(query: ActivityQuery, signal?: AbortSignal): Promise<ActivityResult>;
  getHotspots(options?: HotspotQuery, signal?: AbortSignal): Promise<HotspotResult>;
  getHotspotSessions(query: HotspotSessionsQuery, signal?: AbortSignal): Promise<HotspotSessionsResult>;
  getGraphPath(query: GraphPathQuery, signal?: AbortSignal): Promise<GraphPathResult>;
  getTimeline(query?: TimelineQuery, signal?: AbortSignal): Promise<TimelineResult>;
}

export function createGraphApi(client: ApiTransport): GraphApi {
  return {
    getGraph(options: GraphQuery = {}, signal?: AbortSignal): Promise<GraphQueryResult> {
      return client.request<GraphQueryResult>(
        appendQuery("/api/graph", {
          projectRoot: options.projectRoot,
          projectId: options.projectId,
          limit: options.limit,
          maxNodes: options.maxNodes,
          maxEdges: options.maxEdges,
          pageSize: options.pageSize,
          cursor: options.cursor,
          includeDerived: options.includeDerived ? "true" : undefined,
          coChangeMinSessions: options.coChangeMinSessions,
        }),
        { signal },
      );
    },

    getGraphPath(query: GraphPathQuery, signal?: AbortSignal): Promise<GraphPathResult> {
      return client.request<GraphPathResult>(
        appendQuery("/api/graph/path", {
          projectId: query.projectId,
          from: query.from,
          to: query.to,
          includeDerived: query.includeDerived ? "true" : undefined,
        }),
        { signal },
      );
    },

    getTimeline(query: TimelineQuery = {}, signal?: AbortSignal): Promise<TimelineResult> {
      return client.request<TimelineResult>(
        appendQuery("/api/insights/timeline", {
          projectId: query.projectId,
          from: query.from,
          to: query.to,
          limit: query.limit,
          cursor: query.cursor,
          timeZone: viewerTimeZone(),
        }),
        { signal },
      );
    },

    getActivity(query: ActivityQuery, signal?: AbortSignal): Promise<ActivityResult> {
      return client.request<ActivityResult>(
        appendQuery("/api/insights/activity", {
          projectId: query.projectId,
          from: query.from,
          to: query.to,
          timeZone: viewerTimeZone(),
        }),
        { signal },
      );
    },

    getHotspots(options: HotspotQuery = {}, signal?: AbortSignal): Promise<HotspotResult> {
      return client.request<HotspotResult>(
        appendQuery("/api/insights/hotspots", {
          projectId: options.projectId,
          from: options.from,
          to: options.to,
          groupBy: options.groupBy,
          limit: options.limit,
          timeZone: options.from || options.to ? viewerTimeZone() : undefined,
        }),
        { signal },
      );
    },

    getHotspotSessions(query: HotspotSessionsQuery, signal?: AbortSignal): Promise<HotspotSessionsResult> {
      return client.request<HotspotSessionsResult>(
        appendQuery("/api/insights/hotspots/sessions", {
          projectId: query.projectId,
          path: query.path,
          from: query.from,
          to: query.to,
          // The zone the hotspot answer named, so the dates bound the same instants.
          timeZone: query.timeZone,
          cursor: query.cursor,
          limit: query.limit,
        }),
        { signal },
      );
    },
  };
}
