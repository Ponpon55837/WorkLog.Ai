// A written page's reads page through what waits for it (#659): each Session once, and every read counts what it left.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, KnowledgePageReviewContext } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const START = Date.UTC(2030, 0, 1);
const minute = (n: number) => new Date(START + n * 60_000).toISOString();

type Read = KnowledgePageContext | KnowledgePageReviewContext;

const cleanups: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START + 10_000 * 60_000);
});
afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A page written from one Session at minute 5,000, so an earlier one is late and a later one is new. */
function writtenPage() {
  const directory = makeTemporaryDirectory("wi-page-read-on-");
  const projectRoot = join(directory, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(join(directory, "w.sqlite"));
  cleanups.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  buildProjections(store);
  store.databaseHandle.exec("PRAGMA synchronous = OFF");
  store.updateProject(store.addProject("Apiary", projectRoot).id, { status: "tracked" });
  let serial = 0;
  const finalize = (completed: number): string => {
    vi.advanceTimersByTime(1);
    const saved = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(serial += 1)}`,
      title: `Session ${serial}`,
      summary: "Fictional summary.",
      completedAt: minute(completed),
      changedFiles: ["src/hive.ts"],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const read = (reviewOnly = false): Read => {
    vi.advanceTimersByTime(1);
    const context = store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...(reviewOnly ? { reviewOnly } : {}) });
    if (context.outcome !== "knowledge_page_context" || "focused" in context) throw new Error(context.outcome);
    return context;
  };
  const cited = finalize(5_000);
  const request = () => store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  request();
  const saved = store.saveKnowledgePage({
    projectRoot,
    slug: SLUG,
    idempotencyKey: "first",
    sections: [{ heading: "Hive", content: "Fictional fact.", sourceSessionIds: [cited] }],
    reviewToken: read().reviewToken,
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  /** As the note of a read says: through the last new Session it listed, if any. */
  const mark = (context: Read) => {
    const last =
      "checkedThroughCandidate" in context
        ? context.checkedThroughCandidate
        : context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
    const checked = store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken: context.reviewToken,
      ...(last ? { throughSessionId: last } : {}),
    });
    if (checked.outcome !== "knowledge_page_checked") throw new Error(checked.outcome);
  };
  return { finalize, read, request, mark };
}

const listedOf = (context: Read): string[] => [
  ...context.sessions.map(({ id }) => id),
  ...("unmappedSessions" in context ? context.unmappedSessions.map(({ id }) => id) : []),
];

describe("reading on in a written Knowledge page", () => {
  it.each([
    { fresh: 61, late: 0, rounds: 2 },
    { fresh: 0, late: 201, rounds: 4 },
    { fresh: 61, late: 201, rounds: 6 },
    { fresh: 60, late: 0, rounds: 1 },
  ])("lists $fresh new and $late late Sessions once each", ({ fresh, late, rounds }) => {
    for (const reviewOnly of [false, true]) {
      const page = writtenPage();
      const waiting = [
        ...Array.from({ length: late }, (_, index) => page.finalize(index)),
        ...Array.from({ length: fresh }, (_, index) => page.finalize(5_001 + index)),
      ];
      const listed: string[] = [];
      let reads = 0;
      let context: Read;
      do {
        context = page.read(reviewOnly);
        reads += 1;
        listed.push(...listedOf(context));
        const left = waiting.length - listed.length;
        expect(context.notListed?.waiting ?? 0).toBe(left);
        expect(context.completeness.state).toBe(left > 0 ? "partial" : "complete");
        page.mark(context);
      } while (context.completeness.state === "partial" && reads < 20);
      expect([...listed].sort()).toEqual([...waiting].sort());
      expect(new Set(listed).size).toBe(listed.length);
      if (!reviewOnly) expect(reads).toBeLessThanOrEqual(rounds);
      expect(page.read(reviewOnly)).toMatchObject({ completeness: { state: "complete" }, sessions: [] });
    }
  });

  it("counts the older Sessions a rewrite of a written page does not show", () => {
    const page = writtenPage();
    for (let index = 0; index < 70; index += 1) page.finalize(5_001 + index);
    page.request();

    const context = page.read();

    // 71 readable: the cited one and the 70 after it.
    expect(context).toMatchObject({
      mode: "full",
      notListed: { older: 71 - context.sessions.length },
      completeness: {
        state: "partial",
        reason: "scan_window",
        unresumable: { window: "page.contextSessions", examined: context.sessions.length, limit: 60 },
      },
    });
    expect(context.notListed!.notes.join(" ")).toContain("work_list_sessions");
  });
});
