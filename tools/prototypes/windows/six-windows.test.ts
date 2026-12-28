// Prototype only: one "just over the limit" example per window, on synthetic data, printing what a caller receives.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toFullReport,
} from "../../../packages/storage/src/report-agent-view.js";
import { SESSION_DIGESTS_PAGE_LIMIT } from "../../../packages/schema/src/index.js";
import { omitWhenComplete } from "../../../packages/core/src/index.js";
import { buildProjections } from "../../../tests/helpers/build-projections.js";
import { at, copyRows, fixture, seedKnowledge } from "../../../tests/helpers/repro-fixture.js";

afterEach(() => vi.useRealTimers());

const show = (label: string, value: unknown) =>
  console.log(`\n### ${label}\n${JSON.stringify(value, null, 1).slice(0, 2600)}`);

function finalizeMany(
  f: ReturnType<typeof fixture>,
  owner: { root: string },
  count: number,
  extra: (i: number) => object = () => ({}),
) {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: `s-${i}`,
      title: `Session ${i}`,
      summary: `Summary ${i}.`,
      completedAt: new Date(Date.UTC(2030, 0, 10, 0, i)).toISOString(),
      workSummary: { outcomes: [`Outcome ${i}`], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [`src/area/file-${i}.ts`],
      verification: { status: "passed" },
      ...extra(i),
    } as never);
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    ids.push(result.session.id);
  }
  return ids;
}

describe("six windows, just over", () => {
  it("report.sessions: 201 Sessions in one day, the oldest one failed", () => {
    const f = fixture();
    const owner = f.project("report");
    // i = 0 is the oldest, so it is the one the newest-200 list leaves out.
    finalizeMany(f, owner, 201, (i) =>
      i === 0
        ? {
            verification: { status: "failed", summary: "Broke." },
            workSummary: {
              outcomes: ["x"],
              scope: [],
              decisions: ["Oldest decision"],
              verification: [],
              nextSteps: [],
            },
          }
        : {},
    );
    const day = { language: "zh-TW", period: "day", date: "2030-01-10", timeZone: "UTC" } as const;
    const full = toFullReport(f.store.getReport({ ...day, includeAllEvidence: true }));
    if (full.outcome !== "report") throw new Error(full.outcome);
    show("report view=full", {
      totals: full.totals,
      listed: full.sessions.length,
      sourceSessionIds: full.sourceSessionIds.length,
      projectSourceIds: full.projects.map((p) => [p.sessionCount, p.sourceSessionIds.length]),
      risks: full.risks.map((r) => ({
        kind: r.kind,
        label: r.label,
        detail: r.detail,
        ids: r.sourceSessionIds.length,
      })),
      decisions: full.decisions.length,
      completeness: full.completeness,
    });
    const rest = f.store.getReport(day);
    if (rest.outcome === "report") show("report REST legacy", { sessionTruncation: rest.sessionTruncation });
    const first = f.store.getReportSources({
      ...day,
      limit: SESSION_DIGESTS_PAGE_LIMIT,
      budget: {
        capacity: 24_000,
        frame: (frame) => agentReportFrameLength(frame.report, 24_000),
        weigh: agentSourceWeight,
      },
    });
    if (first.outcome !== "report_sources") throw new Error(first.outcome);
    let agent = omitWhenComplete(toAgentReport(first, 24_000)) as {
      sessions: unknown[];
      completeness?: { nextCursor?: string };
      risks?: unknown;
      totals?: unknown;
    };
    show("report view=agent page 1", {
      totals: agent.totals,
      risks: (agent.risks as any[]).map((r) => ({ label: r.label, detail: r.detail })),
      sessions: agent.sessions.length,
      completeness: agent.completeness,
    });
    let read = agent.sessions.length;
    let pages = 1;
    while (agent.completeness?.nextCursor) {
      const page = f.store.getReportSources({
        ...day,
        cursor: agent.completeness.nextCursor,
        limit: SESSION_DIGESTS_PAGE_LIMIT,
        budget: {
          capacity: 24_000,
          frame: (frame) => agentReportFrameLength(frame.report, 24_000),
          weigh: agentSourceWeight,
        },
      });
      if (page.outcome !== "report_sources") throw new Error(page.outcome);
      agent = omitWhenComplete(toAgentReport(page, 24_000)) as never;
      read += agent.sessions.length;
      pages += 1;
    }
    show("report view=agent walk", { pages, read, lastCompleteness: agent.completeness ?? "absent (= complete)" });
    expect(read).toBe(201);
  });

  it("page.contextSessions: 61 Sessions, first read of a requested page, then by cursor", () => {
    const f = fixture();
    const owner = f.project("page");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 1, 1));
    finalizeMany(f, owner, 61);
    f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
    vi.advanceTimersByTime(1);
    const first = f.store.getKnowledgePageContext({ projectRoot: owner.root, slug: "architecture" }) as never as Record<
      string,
      any
    >;
    show("page full read (61 Sessions)", {
      mode: first.mode,
      sessions: first.sessions.length,
      truncated: first.truncated,
      notListed: first.notListed,
      newSessionCount: first.page.newSessionCount,
      completeness: first.completeness ?? "no such field",
    });
    vi.advanceTimersByTime(1);
    const next = f.store.getKnowledgePageContext({
      projectRoot: owner.root,
      slug: "architecture",
      cursor: first.reviewToken,
    } as never) as never as Record<string, any>;
    show("page full read, cursor", {
      outcome: next.outcome,
      sessions: next.sessions?.length,
      truncated: next.truncated,
      notListed: next.notListed,
    });
  });

  it("page.contextSessions (review) and page.lateSessions: 61 new, then 201 late", () => {
    const f = fixture();
    const owner = f.project("late");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 1, 1));
    const [seed] = finalizeMany(f, owner, 1);
    f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
    vi.advanceTimersByTime(1);
    const read = (extra: object = {}) => {
      vi.advanceTimersByTime(1);
      return f.store.getKnowledgePageContext({
        projectRoot: owner.root,
        slug: "architecture",
        ...extra,
      }) as never as Record<string, any>;
    };
    const saved = f.store.saveKnowledgePage({
      projectRoot: owner.root,
      slug: "architecture",
      idempotencyKey: "v1",
      reviewToken: read().reviewToken,
      sections: [{ heading: "Area", content: "Files live in src/area.", sourceSessionIds: [seed!] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const add = (key: string, minute: number, month: number) => {
      vi.advanceTimersByTime(1);
      const result = f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `${key}.`,
        completedAt: new Date(Date.UTC(2030, month, 20, 0, minute)).toISOString(),
        workSummary: { outcomes: [`${key} outcome`], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/area/file-0.ts"],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result.session.id;
    };
    // 61 new: completed after the page's position (2030-01-10).
    for (let i = 0; i < 61; i += 1) add(`new-${i}`, i, 0);
    const review = read();
    show("page review read, 61 new", {
      mode: review.mode,
      sessions: review.sessions.length,
      reasons: [...new Set(review.sessions.flatMap((s: any) => s.reasons ?? []))],
      truncated: review.truncated,
      notListed: review.notListed,
      newSessionCount: review.page.newSessionCount,
      lateSessionCount: review.page.lateSessionCount,
    });
    const only = read({ reviewOnly: true });
    show("page reviewOnly read, 61 new", {
      review: only.review,
      sessions: only.sessions?.length,
      unmapped: only.unmappedSessions?.length,
      truncated: only.truncated,
      checkedThroughCandidate: only.checkedThroughCandidate,
      newSessionCount: only.page.newSessionCount,
    });
    // Walk: mark checked through the candidate and read again, until nothing is new.
    let rounds = 0;
    let seen = 0;
    let current = review;
    while (current.sessions.filter((s: any) => s.reasons?.includes("new")).length > 0 && rounds < 10) {
      const news = current.sessions.filter((s: any) => s.reasons?.includes("new"));
      seen += news.length;
      const marked = f.store.markKnowledgePageChecked({
        projectRoot: owner.root,
        slug: "architecture",
        reviewToken: current.reviewToken,
        throughSessionId: news.at(-1).id,
      } as never) as Record<string, any>;
      if (rounds === 0)
        show("mark checked receipt", {
          outcome: marked.outcome,
          newSessionCount: marked.page?.newSessionCount,
          warnings: marked.warnings,
        });
      rounds += 1;
      current = read();
    }
    show("page review walk by mark+read", {
      rounds,
      seen,
      leftNew: current.page.newSessionCount,
      truncated: current.truncated,
    });

    // 201 late: completed before the position, received after the review.
    for (let i = 0; i < 201; i += 1) {
      vi.advanceTimersByTime(1);
      const result = f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: `late-${i}`,
        title: `Late ${i}`,
        summary: `late ${i}.`,
        completedAt: new Date(Date.UTC(2029, 11, 1, 0, i)).toISOString(),
        workSummary: { outcomes: [`late ${i}`], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/area/file-0.ts"],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    }
    const late = read();
    show("page review read, 201 late", {
      mode: late.mode,
      sessions: late.sessions.length,
      reasons: [...new Set(late.sessions.flatMap((s: any) => s.reasons ?? []))],
      truncated: late.truncated,
      notListed: late.notListed,
      newSessionCount: late.page.newSessionCount,
      lateSessionCount: late.page.lateSessionCount,
      status: late.page.status,
    });
    let lateRounds = 0;
    let lateSeen = 0;
    let cur = late;
    while (cur.sessions.length > 0 && lateRounds < 40) {
      lateSeen += cur.sessions.length;
      const lastNew = cur.sessions.filter((s: any) => s.reasons?.includes("new")).at(-1);
      const marked = f.store.markKnowledgePageChecked({
        projectRoot: owner.root,
        slug: "architecture",
        reviewToken: cur.reviewToken,
        ...(lastNew ? { throughSessionId: lastNew.id } : {}),
      } as never) as Record<string, any>;
      if (lateRounds === 0)
        show("late mark receipt", {
          outcome: marked.outcome,
          newSessionCount: marked.page?.newSessionCount,
          lateSessionCount: marked.page?.lateSessionCount,
          warnings: marked.warnings,
        });
      if (marked.outcome !== "knowledge_page_checked" && lateRounds === 0) break;
      lateRounds += 1;
      cur = read();
    }
    show("late walk by mark+read", { lateRounds, lateSeen, left: cur.page.lateSessionCount, truncated: cur.truncated });
  });

  it("candidates.overlap: 1,001 Knowledge, the oldest is the duplicate", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 1000, true);
    const request = f.store.requestKnowledgeCandidates(owner.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
    const submitted = f.store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        {
          sourceSessionId: request.request.sourceSessionIds![0]!,
          kind: oldest.kind as never,
          title: oldest.title,
          body: oldest.body,
          rationale: "Probe.",
        },
      ],
    });
    show("submit with 1,001 Knowledge", omitWhenComplete(submitted as never));
  });

  it("candidates.existingTitleLists: 301 active Knowledge with short and with long titles", () => {
    for (const long of [false, true]) {
      const f = fixture();
      const { owner } = seedKnowledge(f, 300, false);
      if (long) f.db.exec("UPDATE knowledge SET title = title || ' ' || printf('%.*c', 100, 'x')");
      const request = f.store.requestKnowledgeCandidates(owner.root);
      if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
      const context = f.store.getKnowledgeCandidateContext({ requestId: request.request.id }) as never as Record<
        string,
        any
      >;
      const shown = Object.values(context.existingKnowledge ?? {}).flatMap((kinds: any) =>
        Object.values(kinds).flat(),
      ).length;
      show(`candidate context, 301 active, long titles=${long}`, {
        shown,
        existingKnowledgeOmitted: context.existingKnowledgeOmitted,
        completeness: context.completeness ?? "no such field",
        keys: Object.keys(context),
        characters: JSON.stringify(context).length,
      });
    }
  });

  it("knowledge.breadth: 201 focused Sessions; the oldest is the only one outside the rule", () => {
    const f = fixture();
    const owner = f.project("breadth");
    finalizeMany(f, owner, 201, (i) => ({ changedFiles: [i === 0 ? "docs/readme.md" : `src/area/file-${i}.ts`] }));
    const recorded = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: "broad",
      kind: "gotcha",
      title: "Broad rule",
      body: "Applies to all of src.",
      appliesTo: ["src/**"],
    }) as Record<string, any>;
    show("recordKnowledge with a broad appliesTo", {
      appliesToBreadth: recorded.appliesToBreadth,
      warnings: recorded.warnings,
      completeness: recorded.completeness ?? "no such field",
    });
  });
});

describe("knowledge.breadth on the stale mark", () => {
  it("201 focused Sessions after a broad rule: what a read of the Knowledge says", () => {
    const f = fixture();
    const owner = f.project("stale");
    const recorded = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: "broad",
      kind: "gotcha",
      title: "Broad rule",
      body: "Applies to all of src.",
      appliesTo: ["src/**"],
    }) as Record<string, any>;
    finalizeMany(f, owner, 201, (i) => ({ changedFiles: [`src/area/file-${i}.ts`] }));
    buildProjections(f.store);
    const history = f.store.getKnowledgeHistory({
      projectRoot: owner.root,
      knowledgeId: recorded.knowledge.id,
    } as never) as Record<string, any>;
    show("work_get_knowledge_history", {
      possiblyStale: history.knowledge?.possiblyStale,
      completeness: history.completeness,
    });
  });
});
