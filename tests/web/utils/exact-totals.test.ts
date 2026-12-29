import { beforeAll, describe, expect, it } from "vitest";
import type {
  KnowledgeCandidateListResult,
  KnowledgeSearchResult,
  PendingCompleteness,
  SessionDecisionListQueryResult,
} from "@work-intelligence/core";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { listPosition } from "../../../apps/web/src/utils/list-position.js";
import { timelineEntryTotal } from "../../../apps/web/src/utils/timeline-entries.js";
import { waitingKnowledge } from "../../../apps/web/src/utils/waiting-knowledge.js";

const decisions = { outcome: "session_decisions", items: [], pendingCount: 7 } as SessionDecisionListQueryResult;
const candidates = {
  outcome: "knowledge_candidates",
  items: [],
  completeness: { state: "complete" },
  total: 2,
} as KnowledgeCandidateListResult;
const stale = (total: number, completeness?: PendingCompleteness): KnowledgeSearchResult => ({
  outcome: "knowledge",
  projects: [],
  items: [],
  pageInfo: {
    page: 1,
    pageSize: 1,
    total,
    totalPages: total,
    from: 1,
    to: 1,
    hasPrevious: false,
    hasNext: total > 1,
    truncated: false,
  },
  ...(completeness ? { completeness } : {}),
});

describe("a place in a list", () => {
  beforeAll(() => loadCatalog(locale.value));

  it("names the place and the total when the total holds it", () => {
    expect(listPosition(1, 1)).toBe(t("attention.position", { index: 1, total: 1 }));
    expect(listPosition(30, 338)).toBe(t("attention.position", { index: 30, total: 338 }));
  });

  it("says nothing without a place or a total, and never “30 of 29”", () => {
    expect(listPosition(0, 5)).toBe("");
    expect(listPosition(3, undefined)).toBe("");
    expect(listPosition(30, 29)).toBe("");
  });
});

describe("the entries of a period", () => {
  it("counts every Session of the stream and every Knowledge event", () => {
    const counts = { passed: 0, failed: 0, partial: 0, inProgress: 0 };
    expect(
      timelineEntryTotal({
        days: [
          { date: "2031-03-01", sessions: 300, ...counts },
          { date: "2031-03-02", sessions: 36, ...counts },
        ],
        completedAfterRange: { sessions: 2, ...counts },
        knowledgeEvents: { created: 5, confirmed: 4, contradicted: 3, superseded: 2 },
      }),
    ).toBe(352);
  });
});

describe("what waits in 工作知識", () => {
  it("adds decisions, candidates and Knowledge that may be out of date", () => {
    expect(waitingKnowledge({ decisions, candidates, stale: stale(4) })).toBe(13);
    expect(waitingKnowledge({ decisions, candidates, stale: stale(0) })).toBe(9);
  });

  it("is unknown, not a smaller number, while one of the three is not counted", () => {
    expect(waitingKnowledge({ decisions: undefined, candidates, stale: stale(4) })).toBeUndefined();
    expect(waitingKnowledge({ decisions, candidates: undefined, stale: stale(4) })).toBeUndefined();
    expect(waitingKnowledge({ decisions, candidates, stale: undefined })).toBeUndefined();
    const pending: PendingCompleteness = { state: "pending", projection: "knowledge_staleness", reason: "behind" };
    expect(waitingKnowledge({ decisions, candidates, stale: stale(3, pending) })).toBeUndefined();
  });
});
