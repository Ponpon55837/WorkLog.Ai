import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import {
  KNOWLEDGE_PAGE_RECEIPT_BOUNDS,
  toKnowledgePageCheckedReceipt,
  toKnowledgePageRequestReceipt,
  toKnowledgePageSaveReceipt,
} from "../../apps/mcp/src/knowledge-page-receipt.js";
import {
  AGENT_ANSWER_CHARACTERS,
  KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES,
  KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES,
  KNOWLEDGE_PAGE_WARNING_CODES,
} from "../../packages/core/src/index.js";
import { saveKnowledgePageInputSchema } from "../../packages/schema/src/index.js";
import { times, wide, type World } from "./write-receipt-bounds/harness.js";
import {
  AROUND,
  AT,
  EVERY_KIND,
  FULL_ID,
  IMPORTED,
  MOST,
  SERVER,
  SKIPPED,
  SKIPPED_RECEIPT,
  WIDE_ID,
  database,
  outcomeBounds,
  type Any,
} from "./write-receipt-bounds/outcome-bounds.js";
import { seedMany } from "./write-receipt-bounds/shared.js";

// The receipts of the Knowledge page writes:
//   R1  max(T, S) ≤ bound(shape) ≤ AGENT_ANSWER_CHARACTERS, for every request and every stored value
//   R2  every outcome has a shape    R3  what the request holds is named by its position there
//   R4  what is left out is marked or counted    R6  a request sent again answers alike

const { largest, opened, call, made } = outcomeBounds(KNOWLEDGE_PAGE_RECEIPT_BOUNDS);

const SLUG = "a".repeat(40);
const TOKEN = "t".repeat(1_000);
const PAGE = {
  id: WIDE_ID,
  slug: SLUG,
  title: IMPORTED,
  question: IMPORTED,
  sections: [{ heading: IMPORTED, content: IMPORTED, sourceSessionIds: [WIDE_ID] }],
  version: MOST,
  status: "has_new_data",
  newSessionCount: MOST,
  needsReview: true,
  updateRequestsWaiting: MOST,
  sourcedThrough: AT,
};
const PAGE_RECEIPT = {
  slug: SLUG,
  version: MOST,
  status: "has_new_data",
  newSessionCount: MOST,
  needsReview: true,
  updateRequestsWaiting: MOST,
};
const PAGE_NOT_FOUND = { outcome: "not_found", next: "work_request_knowledge_page_update", server: SERVER };
const heading = (index: number) => `${index} ${"\\".repeat(110)}`;
/** Twelve sections of two hundred ids each: the most a request may cite. */
const FULL_SECTIONS = times(12, (section) => ({
  heading: heading(section),
  content: "Synthetic.",
  sourceSessionIds: times(200, (index) => `${section}-${index}-${"x".repeat(190)}`),
}));
const EVERY_POSITION = Object.fromEntries(times(12, (section) => [String(section), times(200, (index) => index)]));

describe("static bounds", () => {
  it("every outcome of every operation is within one Agent answer", () => {
    console.info(`Knowledge page receipt bounds (characters): ${JSON.stringify(KNOWLEDGE_PAGE_RECEIPT_BOUNDS)}`);
    expect(KNOWLEDGE_PAGE_RECEIPT_BOUNDS).toEqual({
      work_request_knowledge_page_update: { knowledge_page_update_requested: 963, invalid_page: 202, skipped: 253 },
      work_save_knowledge_page: {
        knowledge_page_saved: 11_195,
        not_found: 209,
        invalid_sources: 9_937,
        invalid_review_token: 202,
        invalid_cursor: 202,
        idempotency_conflict: 198,
        section_not_found: 311,
        stored_value_unreadable: 459,
        page_limit_exceeded: 365,
        version_conflict: 425,
        skipped: 253,
      },
      work_mark_knowledge_page_checked: {
        knowledge_page_checked: 743,
        not_found: 209,
        invalid_review_token: 202,
        invalid_cursor: 202,
        stored_value_unreadable: 459,
        skipped: 253,
      },
    });
    for (const outcomes of Object.values(KNOWLEDGE_PAGE_RECEIPT_BOUNDS)) {
      expect(Math.max(...Object.values(outcomes))).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
  });

  it("the positions reach exactly as far as the lists a request may send", () => {
    const base = { projectRoot: "/synthetic", slug: SLUG, idempotencyKey: "k", reviewToken: TOKEN };
    const accepts = (more: Any) => saveKnowledgePageInputSchema.safeParse({ ...base, ...more }).success;
    const [section] = FULL_SECTIONS;
    const cites = (count: number) => [{ ...section!, sourceSessionIds: times(count, (index) => `session-${index}`) }];
    expect(accepts({ upsertSections: cites(200) })).toBe(true);
    expect(accepts({ upsertSections: cites(201) })).toBe(false);
    const headings = (count: number) => times(count, (index) => `heading ${index}`);
    expect(accepts({ removeHeadings: headings(12) })).toBe(true);
    expect(accepts({ removeHeadings: headings(13) })).toBe(false);
    expect(accepts({ removeHeadings: headings(1), reviewToken: `${TOKEN}t` })).toBe(false);
  });
});

describe("a saved page, at its widest", () => {
  const removeHeadings = times(12, (index) => `gone ${index}`);
  const input = { upsertSections: FULL_SECTIONS, removeHeadings, reviewToken: TOKEN };
  const saved = {
    outcome: "knowledge_page_saved",
    duplicate: false,
    page: PAGE,
    sectionChanges: {
      replaced: times(4, heading),
      added: times(4, (index) => heading(index + 4)),
      unchanged: times(4, (index) => heading(index + 8)),
      // As the page has them; the request may write a heading in another case.
      removed: removeHeadings.map((text) => ` ${text.toUpperCase()} `),
    },
    warnings: KNOWLEDGE_PAGE_WARNING_CODES.map(() => IMPORTED),
    warningCodes: [...KNOWLEDGE_PAGE_WARNING_CODES],
    unreadHistory: MOST,
    droppedSourceSessionIds: FULL_SECTIONS.map((section) => ({
      heading: section.heading,
      sessionIds: section.sourceSessionIds,
    })),
    redactions: EVERY_KIND,
    size: { sectionCount: MOST, maxSections: MOST, contentChars: MOST, maxContentChars: MOST },
    splitSuggestion: { near: ["sections", "content"], headings: [IMPORTED, IMPORTED, IMPORTED], splitWith: IMPORTED },
  } as any;

  it("names sections, headings and sources by position, and repeats no text", () => {
    expect(made("work_save_knowledge_page", toKnowledgePageSaveReceipt(input, saved, AROUND))).toEqual({
      outcome: "knowledge_page_saved",
      duplicate: false,
      page: PAGE_RECEIPT,
      sectionChanges: {
        replaced: [0, 1, 2, 3],
        added: [4, 5, 6, 7],
        unchanged: [8, 9, 10, 11],
        removed: times(12, (index) => index),
      },
      next: "work_get_knowledge_page_context",
      warnings: [...KNOWLEDGE_PAGE_WARNING_CODES],
      unreadHistory: MOST,
      droppedSources: EVERY_POSITION,
      redactions: EVERY_KIND,
      size: saved.size,
      splitSuggestion: { near: ["sections", "content"], headings: 3 },
      server: SERVER,
    });
  });

  it("sends a section update no token, only where to read again", () => {
    const answer = (more: Any = {}) =>
      made("work_save_knowledge_page", toKnowledgePageSaveReceipt(input, { ...saved, ...more }, AROUND));
    for (const receipt of [answer(), answer({ duplicate: true })]) {
      expect(receipt).toMatchObject({ next: "work_get_knowledge_page_context" });
      expect(receipt).not.toHaveProperty("reviewToken");
      expect(receipt).not.toHaveProperty("reviewTokenOmitted");
    }
    const whole = toKnowledgePageSaveReceipt(input, { ...saved, sectionChanges: undefined }, AROUND);
    expect(made("work_save_knowledge_page", whole)).not.toHaveProperty("next");
  });

  it("points at the right section when only some lost sources, also under one heading twice", () => {
    const cited = (ids: number, name: string) => times(ids, (index) => `${name}-${index}`);
    const sections = [
      { heading: "Same", sourceSessionIds: cited(3, "a") },
      { heading: "Same", sourceSessionIds: cited(22, "b") },
      { heading: "Other", sourceSessionIds: cited(20, "c") },
      { heading: "Same", sourceSessionIds: [...cited(21, "d"), "d-20"] },
    ];
    const result = {
      ...saved,
      sectionChanges: undefined,
      droppedSourceSessionIds: [
        { heading: "Same", sessionIds: ["b-0", "b-21"] },
        { heading: "Same", sessionIds: ["d-20"] },
      ],
    };
    const receipt = toKnowledgePageSaveReceipt({ sections, reviewToken: TOKEN }, result, AROUND);
    expect(made("work_save_knowledge_page", receipt).droppedSources).toEqual({ "1": [0, 21], "3": [20, 21] });
  });
});

describe("a refused save has a shape of its own", () => {
  const input = { upsertSections: FULL_SECTIONS, removeHeadings: ["Gone", "Kept"], reviewToken: TOKEN };
  const refused = (result: Any, sent: Any = input) =>
    made("work_save_knowledge_page", toKnowledgePageSaveReceipt(sent as any, result as any, AROUND));

  it("invalid_sources: every cited id at its position", () => {
    const sessionIds = FULL_SECTIONS.flatMap((section) => section.sourceSessionIds);
    const all = refused({ outcome: "invalid_sources", reason: IMPORTED, sessionIds });
    expect(all).toEqual({ outcome: "invalid_sources", sources: EVERY_POSITION, idRule: ID_RULE, server: SERVER });
    const some = refused({ outcome: "invalid_sources", reason: "", sessionIds: [sessionIds[0], sessionIds[401]] });
    expect(some.sources).toEqual({ "0": [0], "2": [1] });
  });

  it("section_not_found and version_conflict: headings at their positions, the others counted", () => {
    expect(refused({ outcome: "section_not_found", reason: IMPORTED, headings: ["Kept"] })).toEqual({
      outcome: "section_not_found",
      missing: { removeHeadings: [1] },
      server: SERVER,
    });
    const conflict = { outcome: "version_conflict", reason: IMPORTED, baseVersion: MOST, currentVersion: MOST };
    const changedHeadings = [` ${heading(11).toUpperCase()}`, "gone", IMPORTED, "Elsewhere"];
    expect(refused({ ...conflict, changedHeadings })).toEqual({
      outcome: "version_conflict",
      baseVersion: MOST,
      currentVersion: MOST,
      next: "work_get_knowledge_page_context",
      changed: { upsertSections: [11], removeHeadings: [0] },
      changedElsewhere: 2,
      server: SERVER,
    });
    // Without the changed headings, only where to read again is added.
    expect(refused(conflict)).toEqual({
      outcome: "version_conflict",
      baseVersion: MOST,
      currentVersion: MOST,
      next: "work_get_knowledge_page_context",
      server: SERVER,
    });
    const whole = refused({ ...conflict, changedHeadings: [heading(3)] }, { sections: FULL_SECTIONS });
    expect(whole).toMatchObject({ changed: { sections: [3] }, changedElsewhere: 0 });
  });

  it("page_limit_exceeded: which limit, and the numbers", () => {
    const over = (sectionCount: number, more: Any = {}) =>
      refused({
        outcome: "page_limit_exceeded",
        reason: IMPORTED,
        sectionCount,
        maxSections: 12,
        contentChars: MOST,
        maxContentChars: 8_000,
        ...more,
      });
    expect(over(13, { splitSuggestion: { near: ["sections"], headings: [IMPORTED], splitWith: IMPORTED } })).toEqual({
      outcome: "page_limit_exceeded",
      code: "too_many_sections",
      sectionCount: 13,
      maxSections: 12,
      contentChars: MOST,
      maxContentChars: 8_000,
      splitSuggestion: { near: ["sections"], headings: 1 },
      server: SERVER,
    });
    expect(over(12)).toMatchObject({ code: "too_much_content" });
    expect(over(0, { contentChars: 0 })).toMatchObject({ code: "no_sections" });
  });

  it("the others: a code, and no sentence", () => {
    for (const outcome of ["invalid_review_token", "invalid_cursor"] as const) {
      const codes =
        outcome === "invalid_cursor" ? KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES : KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES;
      for (const code of codes) {
        const result = { outcome, code, reason: IMPORTED, fix: IMPORTED } as any;
        const said = { outcome, code, server: SERVER };
        expect(refused(result)).toEqual(said);
        expect(made("work_mark_knowledge_page_checked", toKnowledgePageCheckedReceipt(result, AROUND))).toEqual(said);
      }
      expect(refused({ outcome, code: IMPORTED })).toMatchObject({ code: "other" });
    }
    expect(refused({ outcome: "idempotency_conflict", reason: IMPORTED })).toEqual({
      outcome: "idempotency_conflict",
      server: SERVER,
    });
    const notFound = { outcome: "not_found", slug: IMPORTED, reason: IMPORTED } as const;
    expect(refused(notFound)).toEqual(PAGE_NOT_FOUND);
    expect(refused(SKIPPED)).toEqual(SKIPPED_RECEIPT);
    const checked = (result: any) =>
      made("work_mark_knowledge_page_checked", toKnowledgePageCheckedReceipt(result, AROUND));
    expect(checked(notFound)).toEqual(PAGE_NOT_FOUND);
    expect(checked(SKIPPED)).toEqual(SKIPPED_RECEIPT);
    const requested = (result: any) =>
      made("work_request_knowledge_page_update", toKnowledgePageRequestReceipt(result, AROUND));
    expect(requested(SKIPPED)).toEqual(SKIPPED_RECEIPT);
    expect(requested({ outcome: "invalid_page", slug: IMPORTED, reason: IMPORTED })).toEqual({
      outcome: "invalid_page",
      code: "needs_title_and_question",
      server: SERVER,
    });
  });
});

describe("a requested and a checked page, at their widest", () => {
  it("answer with the page's state, and mark what an import made too wide", () => {
    const requested = { outcome: "knowledge_page_update_requested", page: PAGE, redactions: EVERY_KIND } as any;
    expect(made("work_request_knowledge_page_update", toKnowledgePageRequestReceipt(requested, AROUND))).toEqual({
      outcome: "knowledge_page_update_requested",
      page: PAGE_RECEIPT,
      redactions: EVERY_KIND,
      server: SERVER,
    });
    const checked = (page: Any) =>
      made(
        "work_mark_knowledge_page_checked",
        toKnowledgePageCheckedReceipt(
          { outcome: "knowledge_page_checked", page, warningCodes: [...KNOWLEDGE_PAGE_WARNING_CODES] } as any,
          AROUND,
        ),
      );
    expect(checked({ ...PAGE, checkedThrough: { sessionId: FULL_ID, completedAt: AT } })).toEqual({
      outcome: "knowledge_page_checked",
      page: { ...PAGE_RECEIPT, checkedThrough: { sessionId: FULL_ID, completedAt: AT }, sourcedThrough: AT },
      warnings: [...KNOWLEDGE_PAGE_WARNING_CODES],
      server: SERVER,
    });
    const odd = {
      ...PAGE,
      status: IMPORTED,
      sourcedThrough: IMPORTED,
      checkedThrough: { sessionId: WIDE_ID, completedAt: IMPORTED },
    };
    expect(checked(odd).page).toEqual({
      ...PAGE_RECEIPT,
      status: "other",
      sourcedThrough: "other",
      checkedThrough: { sessionIdOmitted: "too_wide", completedAt: "other" },
    });
  });
});

describe("through the store", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const target = (world: World) => ({ projectRoot: world.root, slug: "architecture" });
  const read = (world: World) => {
    vi.advanceTimersByTime(1_000);
    const result = world.store.getKnowledgePageContext(target(world));
    if (!("reviewToken" in result) || !result.reviewToken) throw new Error(result.outcome);
    return result.reviewToken;
  };
  const save = (world: World, idempotencyKey: string, more: Any) => {
    vi.advanceTimersByTime(1_000);
    return call(world, "work_save_knowledge_page", { ...target(world), idempotencyKey, ...more });
  };
  const mark = (world: World, more: Any) =>
    call(world, "work_mark_knowledge_page_checked", { ...target(world), ...more });
  const finish = (world: World, key: string) => {
    vi.advanceTimersByTime(1_000);
    return world.seedSession(key).id;
  };
  const section = (name: string, sourceSessionIds: string[], content = "Synthetic.") => ({
    heading: name,
    content,
    sourceSessionIds,
  });

  it("answers a request, a save, a section update and a check alike when they are sent again", async () => {
    const world = await opened();
    const request = { ...target(world), title: "Synthetic", question: `sk-${"a".repeat(40)}` };
    const requested = await call(world, "work_request_knowledge_page_update", request);
    expect(requested).toMatchObject({ page: { slug: "architecture", version: 0 }, redactions: { total: 1 } });
    expect(requested.page).not.toHaveProperty("sections");

    const ids = seedMany(world, 25);
    const whole = { reviewToken: read(world), sections: [section("Build", ids.slice(0, 2)), section("Deploy", ids)] };
    const first = await save(world, "whole", whole);
    // The five oldest, where the request has them.
    expect(first).toMatchObject({ duplicate: false, droppedSources: { "1": [0, 1, 2, 3, 4] } });
    expect(first.warnings).toEqual(["sources_dropped"]);
    expect(await save(world, "whole", whole)).toEqual({ ...first, duplicate: true });
    // What the receipt leaves out is read with work_get_knowledge_page_context.
    expect(world.store.getKnowledgePageContext({ ...target(world), headings: ["Deploy"] })).toMatchObject({
      sections: [{ heading: "Deploy", sourceSessionIds: ids.slice(5) }],
    });

    finish(world, "later");
    const update = {
      reviewToken: read(world),
      upsertSections: [section("New", ids.slice(0, 1)), section(" build ", ids.slice(0, 2)), section("Deploy", ids)],
    };
    const updated = await save(world, "update", update);
    expect(updated).toMatchObject({
      sectionChanges: { added: [0], unchanged: [2], replaced: [1] },
      droppedSources: { "2": [0, 1, 2, 3, 4] },
      warnings: ["coverage_not_advanced", "sources_dropped"],
      next: "work_get_knowledge_page_context",
    });
    expect(updated).not.toHaveProperty("reviewToken");
    expect(await save(world, "update", update)).toEqual({ ...updated, duplicate: true });

    const token = read(world);
    const checked = await mark(world, { reviewToken: token });
    expect(checked).toMatchObject({ outcome: "knowledge_page_checked", page: { version: 2 } });
    // The first check used the read up: the store says so of the second, which moves nothing.
    expect(await mark(world, { reviewToken: token })).toEqual({ ...checked, warnings: ["progress_stale"] });
  });

  it("names each refusal, with the code of its sentence", async () => {
    const world = await opened();
    const page = target(world);
    const unknown = { ...page, slug: "unknown-page" };
    expect(await call(world, "work_request_knowledge_page_update", unknown)).toMatchObject({ outcome: "invalid_page" });
    expect(await mark(world, { ...unknown, reviewToken: "x" })).toMatchObject({ outcome: "not_found" });
    const source = finish(world, "source");
    const sections = [section("Build", [source]), section("Deploy", [source])];
    expect(await save(world, "none", { sections })).toMatchObject({ outcome: "not_found" });

    await call(world, "work_request_knowledge_page_update", page);
    const unchecked = await save(world, "whole", { sections });
    expect(unchecked.warnings).toEqual(["missing_review_token"]);
    // The request sent again still has no token, and says so.
    expect(await save(world, "whole", { sections })).toEqual({ ...unchecked, duplicate: true });
    expect(await save(world, "whole", { sections: [section("Build", [source])] })).toMatchObject({
      outcome: "idempotency_conflict",
    });
    expect(await save(world, "bad", { sections: [section("Build", [source, "none"])] })).toMatchObject({
      outcome: "invalid_sources",
      sources: { "0": [1] },
    });

    const stale = read(world);
    await save(world, "deploy", { reviewToken: stale, upsertSections: [section("Deploy", [source], "Changed.")] });
    const late = { reviewToken: stale, upsertSections: [section("Build", [source]), section("deploy", [source])] };
    expect(await save(world, "late", late)).toMatchObject({
      outcome: "version_conflict",
      baseVersion: 1,
      currentVersion: 2,
      changed: { upsertSections: [1] },
      changedElsewhere: 0,
    });
    const fresh = read(world);
    expect(await save(world, "missing", { reviewToken: fresh, removeHeadings: ["Build", "None"] })).toMatchObject({
      outcome: "section_not_found",
      missing: { removeHeadings: [1] },
    });
    expect(await save(world, "empty", { reviewToken: fresh, removeHeadings: ["Build", "Deploy"] })).toMatchObject({
      outcome: "page_limit_exceeded",
      code: "no_sections",
      sectionCount: 0,
    });

    const cell = database(world).prepare("SELECT sections_json FROM knowledge_pages WHERE slug = ?");
    const { sections_json: intact } = cell.get(page.slug) as { sections_json: string };
    const store = database(world).prepare("UPDATE knowledge_pages SET sections_json = ? WHERE slug = ?");
    store.run('{"not":"a list"}', page.slug);
    expect(
      await save(world, "unreadable", { reviewToken: fresh, upsertSections: [section("Build", [source])] }),
    ).toMatchObject({ outcome: "stored_value_unreadable" });
    expect(await mark(world, { reviewToken: fresh })).toMatchObject({
      outcome: "stored_value_unreadable",
      field: "sections",
    });
    store.run(intact, page.slug);

    const code = (answer: Any) => `${answer.outcome}: ${answer.code}`;
    expect(code(await mark(world, { throughSessionId: source }))).toBe("invalid_review_token: token_missing");
    expect(code(await mark(world, { reviewToken: "kpr3.x" }))).toBe("invalid_review_token: not_this_page");
    expect(code(await save(world, "foreign", { reviewToken: "kpr3.x", sections }))).toBe(
      "invalid_review_token: not_this_page",
    );
    const cursor = { reviewToken: fresh, throughSessionId: "none" };
    expect(code(await mark(world, cursor))).toBe("invalid_cursor: not_a_finished_session");
    const later = finish(world, "later");
    expect(code(await mark(world, { reviewToken: fresh, throughSessionId: later }))).toBe("invalid_cursor: past_read");
    const now = read(world);
    await mark(world, { reviewToken: now, throughSessionId: later });
    expect(code(await mark(world, { reviewToken: read(world), throughSessionId: source }))).toBe(
      "invalid_cursor: before_position",
    );
    const asked = read(world);
    world.store.requestKnowledgePageUpdate({ ...page, title: "Synthetic", question: "Another?" }, "web");
    expect(code(await mark(world, { reviewToken: asked }))).toBe("invalid_review_token: question_changed");
    const before = read(world);
    database(world).exec("UPDATE knowledge_page_versions SET id = 'copy-' || version");
    expect(code(await mark(world, { reviewToken: before }))).toBe("invalid_review_token: content_changed");

    world.store.updateProject(world.projectId, { status: "paused" });
    const paused = { outcome: "skipped", projectStatus: "paused" };
    expect(await save(world, "paused", { sections })).toMatchObject(paused);
    expect(await mark(world, { reviewToken: before })).toMatchObject(paused);
    expect(await call(world, "work_request_knowledge_page_update", page)).toMatchObject(paused);
  });

  it("holds over an imported page and an imported Session id", async () => {
    const world = await opened();
    await call(world, "work_request_knowledge_page_update", target(world));
    const ids = [finish(world, "one"), finish(world, "two")];
    await save(world, "whole", { reviewToken: read(world), sections: [section("Build", ids)] });
    const db = database(world);
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(WIDE_ID, ids[1]!);
    db.prepare("UPDATE knowledge_pages SET title = ?, question = ?, checked_through_session_id = ?").run(
      IMPORTED,
      IMPORTED,
      WIDE_ID,
    );
    const checked = await mark(world, { reviewToken: read(world) });
    expect(checked.page).toMatchObject({ needsReview: true });
    expect(JSON.stringify(checked)).not.toContain("\\u0001");
    const updated = await save(world, "update", {
      reviewToken: read(world),
      upsertSections: [section(wide(120), [ids[0]!])],
    });
    expect(updated).toMatchObject({ sectionChanges: { added: [0] } });
    expect(updated).toMatchObject({ next: "work_get_knowledge_page_context" });
    expect(updated).not.toHaveProperty("reviewToken");
    expect(await call(world, "work_request_knowledge_page_update", target(world))).toMatchObject({
      page: { needsReview: true },
    });
  });
});

describe("measured", () => {
  it("prints the largest answer of each outcome", () => {
    console.info(`Knowledge page receipt sizes (characters): ${JSON.stringify(largest)}`);
    expect(Object.keys(largest).sort()).toEqual(
      Object.entries(KNOWLEDGE_PAGE_RECEIPT_BOUNDS)
        .flatMap(([operation, outcomes]) => Object.keys(outcomes).map((outcome) => `${operation} ${outcome}`))
        .sort(),
    );
  });
});
