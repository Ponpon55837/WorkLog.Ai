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
import { appendQuery, flag, type ApiTransport } from "./transport";
import { datesTimeZone, viewerTimeZone } from "../utils/time-zone";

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
      const { includeDerived, ...query } = options;
      return client.request<GraphQueryResult>(
        appendQuery("/api/graph", { ...query, includeDerived: flag(includeDerived) }),
        { signal },
      );
    },

    getGraphPath(options: GraphPathQuery, signal?: AbortSignal): Promise<GraphPathResult> {
      const { includeDerived, ...query } = options;
      return client.request<GraphPathResult>(
        appendQuery("/api/graph/path", { ...query, includeDerived: flag(includeDerived) }),
        { signal },
      );
    },

    getTimeline(query: TimelineQuery = {}, signal?: AbortSignal): Promise<TimelineResult> {
      return client.request<TimelineResult>(
        appendQuery("/api/insights/timeline", { ...query, timeZone: viewerTimeZone() }),
        { signal },
      );
    },

    getActivity(query: ActivityQuery, signal?: AbortSignal): Promise<ActivityResult> {
      return client.request<ActivityResult>(
        appendQuery("/api/insights/activity", { ...query, timeZone: viewerTimeZone() }),
        { signal },
      );
    },

    getHotspots(query: HotspotQuery = {}, signal?: AbortSignal): Promise<HotspotResult> {
      return client.request<HotspotResult>(
        appendQuery("/api/insights/hotspots", { ...query, timeZone: datesTimeZone(query) }),
        { signal },
      );
    },

    getHotspotSessions(query: HotspotSessionsQuery, signal?: AbortSignal): Promise<HotspotSessionsResult> {
      // Its timeZone is the one the hotspot answer named, so the dates bound the same instants.
      return client.request<HotspotSessionsResult>(appendQuery("/api/insights/hotspots/sessions", { ...query }), {
        signal,
      });
    },
  };
}
