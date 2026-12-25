export const GRAPH_TABS = ["graph", "timeline", "hotspots"] as const;
export type GraphTab = (typeof GRAPH_TABS)[number];
