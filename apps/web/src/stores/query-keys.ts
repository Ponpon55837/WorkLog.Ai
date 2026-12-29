const reportsViewKey = ["view", "reports"] as const;
const knowledgeListKey = ["knowledge", "list"] as const;

export const queryKeys = {
  reportPresentation: ["report-presentation"] as const,
  app: {
    health: ["app", "health"] as const,
  },
  attention: {
    list: ["attention", "list"] as const,
    /** The unnarrowed first page, for the sidebar count and the list alike. One entry keeps one `enabled`, so only the attention store defines it. */
    overview: ["attention", "list", "overview"] as const,
    /** Under the list prefix: what is put away, answered or added to it changes this count. */
    waitingKnowledge: ["attention", "list", "waiting-knowledge"] as const,
    /** What the reader says under one pointer; outside the list prefix, so saving a display choice does not reread it. */
    detail: ["attention", "detail"] as const,
    /** A list row that reads nothing still needs a key of its own. */
    unread: ["attention", "detail", "unread"] as const,
  },
  dashboard: {
    summary: ["dashboard"] as const,
    overview: ["dashboard", "overview"] as const,
    activity: ["dashboard", "activity"] as const,
    // Under the Knowledge list prefix: its numbers are Knowledge events, so every Knowledge write refreshes them.
    cycleTimeline: [...knowledgeListKey, "cycle-timeline"] as const,
  },
  commandPalette: {
    search: ["command-palette", "search"] as const,
    /** Under `search`, so whatever refreshes the palette refreshes the page search with it. */
    pageSearch: ["command-palette", "search", "pages"] as const,
  },
  projects: {
    list: ["projects"] as const,
    deletionAudits: ["project-deletion-audits"] as const,
    backups: ["projects", "backups"] as const,
    handoffImportPreview: ["projects", "handoff-import-preview"] as const,
    projectDataImportPreview: ["projects", "data-import-preview"] as const,
    /** What an export would hold: the prefix of the two below, so an import refreshes both. */
    dataExport: ["projects", "data-export"] as const,
    exportCounts: ["projects", "data-export", "counts"] as const,
    exportPreview: ["projects", "data-export", "preview"] as const,
    importDifferences: ["projects", "import-differences"] as const,
    importHistory: ["import-history"] as const,
    metadataBackfillView: ["projects", "metadata-backfill-view"] as const,
    metadataBackfillPreview: ["projects", "metadata-backfill-preview"] as const,
  },
  knowledge: {
    list: knowledgeListKey,
    history: ["knowledge", "history"] as const,
    /** The rules that replaced one item, by the id of that item. */
    fork: ["knowledge", "fork"] as const,
    conventions: ["knowledge", "conventions"] as const,
    candidates: ["knowledge", "candidates"] as const,
    pages: ["knowledge", "pages"] as const,
    pagesCycle: ["knowledge", "pages", "cycle"] as const,
    pageVersions: ["knowledge", "page-versions"] as const,
    /** One version by ID: version rows are never rewritten, so nothing invalidates it. */
    pageVersion: ["knowledge", "page-version"] as const,
  },
  sessionDecisions: {
    list: ["session-decisions", "list"] as const,
  },
  agentReview: {
    root: ["agent-review"] as const,
    requests: ["agent-review", "requests"] as const,
    pending: ["agent-review", "pending"] as const,
    candidates: ["knowledge", "candidates", "agent-reviewed"] as const,
    knowledge: [...knowledgeListKey, "agent-reviewed"] as const,
  },
  outstandingCleanup: {
    requests: ["outstanding-cleanup", "requests"] as const,
    proposals: ["outstanding-cleanup", "proposals"] as const,
  },
  outstandingItems: {
    list: ["outstanding-items", "list"] as const,
    pendingTotal: ["outstanding-items", "list", "pending-total"] as const,
    pendingByProject: ["outstanding-items", "pending-by-project"] as const,
  },
  sessions: {
    list: ["sessions", "list"] as const,
    agents: ["sessions", "agents"] as const,
    detail: ["sessions", "detail"] as const,
    related: ["sessions", "related"] as const,
    voidImpact: ["sessions", "void-impact"] as const,
    linkCandidates: ["sessions", "link-candidates"] as const,
  },
  agentReads: {
    all: ["agent-reads"] as const,
    list: ["agent-reads", "list"] as const,
    session: ["agent-reads", "session"] as const,
    stats: ["agent-reads", "stats"] as const,
  },
  reports: {
    report: [...reportsViewKey, "report"] as const,
    // Under the report's own prefix: whatever changes its numbers changes its lists.
    lists: [...reportsViewKey, "report", "list"] as const,
    sessions: [...reportsViewKey, "sessions"] as const,
    synthesis: [...reportsViewKey, "synthesis"] as const,
  },
  usage: {
    projects: ["usage", "projects"] as const,
  },
  views: {
    graph: ["view", "graph"] as const,
    hotspots: ["view", "graph", "hotspots"] as const,
    hotspotSessions: ["view", "graph", "hotspots", "sessions"] as const,
    timeline: ["view", "graph", "timeline"] as const,
    // Under the graph prefix too: whatever changes a Session, a link or Knowledge changes what a thread says.
    threads: ["view", "graph", "threads"] as const,
    // Under the graph prefix on purpose: the timeline holds Knowledge events, and every Knowledge write already
    // invalidates `graph`, which refreshes the work-history day summaries too.
    sessionDays: ["view", "graph", "session-days"] as const,
    reports: reportsViewKey,
    sessions: ["view", "sessions"] as const,
    systemStatus: ["view", "system-status"] as const,
  },
};
