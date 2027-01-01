import { describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  answerFrameLength,
  countedSources,
  itemWeight,
  listFrameLength,
  widestCompleteness,
  type Completeness,
  type MetadataBackfillItem,
  type MetadataBackfillRequest,
} from "../../packages/core/src/index.js";
import { BACKFILL_CONTEXT_PAGE_LIMIT, BACKFILL_PREVIEW_PAGE_LIMIT } from "../../packages/schema/src/index.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Store = Fixture["store"];
interface Page {
  outcome: string;
  project?: { id: string; name: string };
  request?: MetadataBackfillRequest;
  items: MetadataBackfillItem[];
  completeness: Completeness;
}

/** The preview's answer budget as the MCP uses it. */
const PREVIEW_ANSWER = {
  capacity: AGENT_ANSWER_CHARACTERS,
  frame: (frame: { project?: { id: string; name: string } }) =>
    listFrameLength("backfill_preview", KEYSET_CURSOR_SHAPES.backfillPreview, frame),
  weigh: (item: MetadataBackfillItem) => itemWeight(item),
};

/** The context's answer budget as the MCP uses it: its frame is the request, with its counted sources. */
const CONTEXT_ANSWER = {
  capacity: AGENT_ANSWER_CHARACTERS,
  frame: (frame: { request: MetadataBackfillRequest }) =>
    answerFrameLength({
      outcome: "metadata_backfill_context",
      request: countedSources(frame.request),
      items: [],
      completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
    }),
  weigh: (item: MetadataBackfillItem) => itemWeight(item),
};

function nextCursor(page: Page): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

function readAll(read: (cursor?: string) => unknown, between?: (page: Page) => void): Page[] {
  const pages: Page[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 10_000; index += 1) {
    const page = read(cursor) as Page;
    if (page.outcome !== "backfill_preview" && page.outcome !== "metadata_backfill_context")
      throw new Error(`Unexpected outcome ${page.outcome}.`);
    pages.push(page);
    between?.(page);
    cursor = nextCursor(page);
    if (!cursor) return pages;
  }
  throw new Error("The list did not end.");
}

const sessionsOf = (pages: Page[]) => pages.flatMap((page) => page.items.map((item) => item.sessionId));

/** `count` Sessions of one project, every one with a gap: no verification, and every other one no changed files. */
function seedGaps(f: Fixture, count: number, name = `gaps-${Math.random().toString(36).slice(2, 8)}`) {
  const owner = f.project(name);
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    // Coarse times (ties on purpose).
    ids.push(f.finalize(owner, `${name}-${index}`, { completedAt: at(1, index % 7), files: ["src/a.ts"] }));
  }
  f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE project_id = ?").run(owner.id);
  f.db
    .prepare(
      "UPDATE sessions SET changed_files_json = '[]', changed_files_confirmed = 0 WHERE project_id = ? AND rowid % 2 = 0",
    )
    .run(owner.id);
  return { owner, ids };
}

function fill(store: Store, sessionId: string, requestId?: string) {
  const result = store.applyMetadataBackfill({
    ...(requestId ? { requestId } : {}),
    updates: [{ sessionId, changedFiles: ["src/filled.ts"], verification: { status: "passed" } }],
  });
  if (result.outcome !== "backfill_applied" || result.updated.length !== 1) throw new Error("Not filled.");
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("work_preview_metadata_backfill by keyset cursor", () => {
  it("lists the tracked Sessions with gaps in the Web preview's order and set, malformed rows included", () => {
    const f = fixture();
    const { owner } = seedGaps(f, 30);
    seedGaps(f, 12);
    const paused = seedGaps(f, 4);
    f.store.updateProject(paused.owner.id, { status: "paused" });
    // Rows that only the mapper's own reading decides: invalid JSON, a non-array list, a list of non-strings.
    const rows = f.db.prepare("SELECT id FROM sessions WHERE project_id = ? LIMIT 4").all(owner.id) as Array<{
      id: string;
    }>;
    const malformed = ["{", '{"a":1}', "[1,2]", '["ok"]'];
    for (const [index, row] of rows.entries())
      f.db
        .prepare("UPDATE sessions SET changed_files_json = ?, verification_json = ? WHERE id = ?")
        .run(malformed[index]!, index === 3 ? '{"status":"passed"}' : "0", row.id);

    for (const projectRoot of [undefined, owner.root]) {
      const web = f.store.previewMetadataBackfill({ ...(projectRoot ? { projectRoot } : {}), limit: 500 });
      if (web.outcome !== "backfill_preview") throw new Error(web.outcome);
      const pages = readAll((cursor) =>
        f.store.previewMetadataBackfillByCursor({ ...(projectRoot ? { projectRoot } : {}), cursor, limit: 7 }),
      );
      expect(sessionsOf(pages)).toEqual(web.items.map((item) => item.sessionId));
      for (const page of pages) for (const item of page.items) expect(item.gaps.length).toBeGreaterThan(0);
      expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
      // The Web's totals come from the per-revision aggregate, its items from the walk: the two agree, malformed rows
      // included, and `truncated` is the walk's look-ahead (more than `limit` follow, or not).
      const walked = pages.flatMap((page) => page.items);
      expect(web.truncated).toBe(false);
      const isUnreadable = (item: (typeof walked)[number], part = "verification") =>
        item.unreadable?.some((each) => each === part) ?? false;
      expect(web.totals).toEqual({
        needsBackfill: walked.length,
        changedFilesMissing: walked.filter(
          (item) => item.gaps.includes("changed_files") && !isUnreadable(item, "changedFiles"),
        ).length,
        changedFilesUnreadable: 3,
        verificationMissing: walked.filter((item) => item.verificationStatus === "not_supplied" && !isUnreadable(item))
          .length,
        verificationUnreadable: 3,
        verificationNotRun: walked.filter((item) => item.verificationStatus === "not_run").length,
      });
      expect(walked.filter((item) => isUnreadable(item))).toHaveLength(3);
      expect(walked.filter((item) => isUnreadable(item, "changedFiles"))).toHaveLength(3);
      for (const limit of [walked.length, walked.length - 1]) {
        const cut = f.store.previewMetadataBackfill({ ...(projectRoot ? { projectRoot } : {}), limit });
        if (cut.outcome !== "backfill_preview") throw new Error(cut.outcome);
        expect(cut.items.map((item) => item.sessionId)).toEqual(sessionsOf(pages).slice(0, limit));
        expect(cut.truncated).toBe(limit < walked.length);
      }
    }
  });

  it("reads the Web's preview past one page of L, and says it is truncated only when more follow", () => {
    const f = fixture();
    seedGaps(f, BACKFILL_PREVIEW_PAGE_LIMIT * 2 + 5);
    const walked = sessionsOf(readAll((cursor) => f.store.previewMetadataBackfillByCursor({ cursor })));
    for (const limit of [BACKFILL_PREVIEW_PAGE_LIMIT + 1, walked.length - 1, walked.length, 500]) {
      const web = f.store.previewMetadataBackfill({ limit });
      if (web.outcome !== "backfill_preview") throw new Error(web.outcome);
      expect(web.items.map((item) => item.sessionId)).toEqual(walked.slice(0, limit));
      expect(web.truncated).toBe(limit < walked.length);
      expect(web.totals.needsBackfill).toBe(walked.length);
    }
  });

  // Card 1 acceptance 3.
  it("cuts every page to the longest prefix within the budget, none empty, the last complete", () => {
    const f = fixture();
    const { ids } = seedGaps(f, 160, `budget-${"y".repeat(120)}`);
    // The preview's order from the seed's own facts: newest completion (hour index % 7) first, then latest inserted.
    const ordered = ids
      .map((id, index) => ({ id, index }))
      .sort((left, right) => (right.index % 7) - (left.index % 7) || right.index - left.index)
      .map(({ id }) => id);
    const pages = readAll((cursor) => f.store.previewMetadataBackfillByCursor({ cursor, budget: PREVIEW_ANSWER }));
    expect(pages.length).toBeGreaterThan(1);
    expect(sessionsOf(pages)).toEqual(ordered);
    for (const page of pages) {
      expect(page.items.length).toBeGreaterThan(0);
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
    for (const [index, page] of pages.slice(0, -1).entries()) {
      expect(page.completeness).toMatchObject({ reason: "response_budget" });
      const used = PREVIEW_ANSWER.frame(page) + page.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(pages[index + 1]!.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
  });

  // Card 1 acceptance 2, display class: a Session whose gap and completion time stay is listed exactly once.
  it("lists every Session that keeps its gap exactly once over 100 random interleavings", () => {
    const f = fixture();
    let failures = 0;
    for (let run = 0; run < 100; run += 1) {
      const next = random(run + 1);
      const { owner, ids } = seedGaps(f, 20, `mix-${run}`);
      const touched = new Set<string>();
      let added = 0;
      const seen = sessionsOf(
        readAll(
          (cursor) => f.store.previewMetadataBackfillByCursor({ projectRoot: owner.root, cursor, limit: 3 }),
          () => {
            for (let step = 0; step < 2; step += 1) {
              const pick = ids[Math.floor(next() * ids.length)]!;
              if (next() < 0.5) {
                touched.add(pick);
                fill(f.store, pick);
              } else {
                added += 1;
                const id = f.finalize(owner, `mix-${run}-new-${added}`, {
                  completedAt: at(1, Math.floor(next() * 7)),
                  files: ["src/a.ts"],
                });
                f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(id);
              }
            }
          },
        ),
      );
      const missed = ids.filter((id) => !touched.has(id) && !seen.includes(id));
      if (missed.length > 0 || seen.length !== new Set(seen).size) failures += 1;
      f.store.updateProject(owner.id, { status: "paused" });
    }
    expect(failures).toBe(0);
  });

  it("refuses a cursor of another project or of every project", () => {
    const f = fixture();
    const { owner } = seedGaps(f, 10);
    const other = seedGaps(f, 10);
    const first = f.store.previewMetadataBackfillByCursor({ projectRoot: owner.root, limit: 3 }) as Page;
    const cursor = nextCursor(first)!;
    expect(f.store.previewMetadataBackfillByCursor({ projectRoot: other.owner.root, cursor }).outcome).toBe(
      "invalid_cursor",
    );
    expect(f.store.previewMetadataBackfillByCursor({ cursor }).outcome).toBe("invalid_cursor");
    expect(f.store.previewMetadataBackfillByCursor({ projectRoot: owner.root, cursor }).outcome).toBe(
      "backfill_preview",
    );
  });
});

describe("work_get_metadata_backfill_context by keyset cursor", () => {
  function request(f: Fixture, projectId: string | undefined, key: string): MetadataBackfillRequest {
    const created = f.store.createMetadataBackfillRequest({ ...(projectId ? { projectId } : {}), idempotencyKey: key });
    if (created.outcome !== "metadata_backfill_request") throw new Error(created.outcome);
    return created.request;
  }

  it("lists the open gaps in the request's saved order, moving it to processing, and completes it from the start", () => {
    const f = fixture();
    const { owner } = seedGaps(f, 12);
    const saved = request(f, owner.id, "order");
    expect(saved.status).toBe("pending");
    const pages = readAll((cursor) => f.store.getMetadataBackfillContext({ requestId: saved.id, cursor, limit: 5 }));
    expect(sessionsOf(pages)).toEqual(saved.sourceSessionIds);
    expect(pages.map((page) => page.items.length)).toEqual([5, 5, 2]);
    expect(pages[0]!.request).toMatchObject({ status: "processing", startedAt: expect.any(String) });

    // A gap filled is gone from the next read; a cursor page past every gap completes nothing.
    for (const id of saved.sourceSessionIds.slice(0, 11)) fill(f.store, id, saved.id);
    const tail = f.store.getMetadataBackfillContext({
      requestId: saved.id,
      cursor: nextCursor(pages[1]!),
    }) as Page;
    expect(tail.items.map((item) => item.sessionId)).toEqual([saved.sourceSessionIds[11]]);
    fill(f.store, saved.sourceSessionIds[11]!);
    const after = f.store.getMetadataBackfillContext({ requestId: saved.id, cursor: nextCursor(pages[1]!) }) as Page;
    expect(after.items).toEqual([]);
    expect(after.request!.status).toBe("processing");
    const fromStart = f.store.getMetadataBackfillContext({ requestId: saved.id }) as Page;
    expect(fromStart.items).toEqual([]);
    expect(fromStart.completeness).toEqual({ state: "complete" });
    expect(fromStart.request).toMatchObject({ status: "completed", completedAt: expect.any(String) });
  });

  // Card 1 acceptance 2, walk class: every Session that keeps its gap is read exactly once while others are filled.
  it("lists every Session that keeps its gap exactly once over 100 random interleavings", () => {
    const f = fixture();
    let failures = 0;
    for (let run = 0; run < 100; run += 1) {
      const next = random(run + 7);
      const { owner } = seedGaps(f, 15, `walk-${run}`);
      const saved = request(f, owner.id, `walk-${run}`);
      const touched = new Set<string>();
      const seen = sessionsOf(
        readAll(
          (cursor) => f.store.getMetadataBackfillContext({ requestId: saved.id, cursor, limit: 2 }),
          () => {
            const pick = saved.sourceSessionIds[Math.floor(next() * saved.sourceSessionIds.length)]!;
            if (next() < 0.6 && !touched.has(pick)) {
              touched.add(pick);
              fill(f.store, pick, saved.id);
            }
          },
        ),
      );
      const missed = saved.sourceSessionIds.filter((id) => !touched.has(id) && !seen.includes(id));
      const outOfOrder = seen.some(
        (id, index) =>
          index > 0 && saved.sourceSessionIds.indexOf(id) < saved.sourceSessionIds.indexOf(seen[index - 1]!),
      );
      if (missed.length > 0 || outOfOrder || seen.length !== new Set(seen).size) failures += 1;
    }
    expect(failures).toBe(0);
  });

  // Card 1 acceptance 3, with the request as the frame.
  it("cuts every page to the longest prefix within the budget, none empty, the last complete", () => {
    const f = fixture();
    seedGaps(f, 200, "ctx");
    const saved = request(f, undefined, "budget");
    // Next-fit by hand over the whole list, the request's frame first: where each page must end.
    const items: MetadataBackfillItem[] = [];
    let cursor: string | undefined;
    do {
      const page = f.store.getMetadataBackfillContextForAgent({ requestId: saved.id, cursor, limit: 5 }) as Page;
      items.push(...page.items);
      cursor = nextCursor(page);
    } while (cursor);
    const frame = CONTEXT_ANSWER.frame({
      request: { ...saved, status: "processing", startedAt: "2026-01-01T00:00:00.000Z" },
    });
    const expected: number[] = [];
    let used = frame;
    let count = 0;
    for (const item of items) {
      if (count > 0 && used + itemWeight(item) > AGENT_ANSWER_CHARACTERS) {
        expected.push(count);
        used = frame;
        count = 0;
      }
      used += itemWeight(item);
      count += 1;
    }
    expected.push(count);
    const pages = readAll((cursor) =>
      f.store.getMetadataBackfillContextForAgent({ requestId: saved.id, cursor, budget: CONTEXT_ANSWER }),
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(sessionsOf(pages)).toEqual(saved.sourceSessionIds);
    expect(pages.map((page) => page.items.length)).toEqual(expected);
    for (const page of pages) {
      expect(page.items.length).toBeGreaterThan(0);
      const sent = { ...page, request: countedSources(page.request!) };
      expect(JSON.stringify(sent).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
    for (const [index, page] of pages.slice(0, -1).entries()) {
      expect(page.completeness).toMatchObject({ reason: "response_budget" });
      const used =
        CONTEXT_ANSWER.frame({ request: page.request! }) + page.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(pages[index + 1]!.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
  });

  it("returns every remaining gap after an apply, past one page of L", () => {
    const f = fixture();
    const { owner } = seedGaps(f, BACKFILL_CONTEXT_PAGE_LIMIT + 12);
    const saved = request(f, owner.id, "remaining");
    const result = f.store.applyMetadataBackfill({
      requestId: saved.id,
      updates: [
        { sessionId: saved.sourceSessionIds[0]!, changedFiles: ["src/x.ts"], verification: { status: "passed" } },
      ],
    });
    if (result.outcome !== "backfill_applied") throw new Error(result.outcome);
    expect(result.remainingItems!.map((item) => item.sessionId)).toEqual(saved.sourceSessionIds.slice(1));
  });

  it("refuses a cursor of another request", () => {
    const f = fixture();
    const { owner } = seedGaps(f, 8);
    const one = request(f, owner.id, "one");
    const cursor = nextCursor(f.store.getMetadataBackfillContext({ requestId: one.id, limit: 3 }) as Page)!;
    f.store.cancelMetadataBackfillRequest(one.id);
    const two = request(f, owner.id, "two");
    expect(f.store.getMetadataBackfillContext({ requestId: two.id, cursor }).outcome).toBe("invalid_cursor");
  });
});
