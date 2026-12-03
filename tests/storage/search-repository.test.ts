import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput, RecallResult } from "../../packages/core/src/index.js";
import {
  normalizePath,
  normalizeReference,
  parseQueryWords,
  pathMatchStrength,
  splitMarkdownSections,
  tokenize,
} from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-search-test-"));
  tempDirs.push(directory);
  return directory;
}

function trackedStore(databasePath = ":memory:"): { store: WorkIntelligenceStore; root: string; projectId: string } {
  const root = tempDir();
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, projectId: project.id };
}

function finalize(
  store: WorkIntelligenceStore,
  root: string,
  key: string,
  overrides: Partial<FinalizeSessionInput> = {},
): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: "Routine maintenance.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...overrides,
  });
  if (result.outcome !== "finalized") {
    throw new Error(`Expected ${key} to finalize, got ${result.outcome}`);
  }
  return result.session.id;
}

function recall(store: WorkIntelligenceStore, input: Parameters<WorkIntelligenceStore["recall"]>[0]): RecallResult {
  const result = store.recall(input);
  if (result.outcome !== "recall") {
    throw new Error(`Expected recall, got ${result.outcome}`);
  }
  return result;
}

describe("search text", () => {
  it("tokenizes identifiers into parts and CJK runs into bigrams", () => {
    expect(tokenize("searchRepository")).toEqual(["searchrepository", "search", "repository"]);
    expect(tokenize("work_get_context")).toEqual(["work", "get", "context"]);
    expect(tokenize("檢索品質")).toEqual(["檢索", "索品", "品質"]);
    expect(tokenize("索引")).toEqual(["索引"]);
    expect(tokenize("HTTPServer 索引 v2")).toEqual(["httpserver", "http", "server", "索引", "v2"]);
  });

  it("keeps the verified symbol language names as distinct tokens and leaves other symbols alone", () => {
    expect(tokenize("C++ compiler")).toEqual(["cplusplus", "compiler"]);
    expect(tokenize("c# (F#) 用C#寫 C++17")).toEqual(["csharp", "fsharp", "用", "csharp", "寫", "cplusplus", "17"]);
    expect(tokenize("abc# a+b c+++ ++ # x#")).toEqual(["abc"]);
    expect(parseQueryWords("C# compiler")).toEqual([
      { word: "C#", terms: ["csharp"] },
      { word: "compiler", terms: ["compiler"] },
    ]);
    expect(parseQueryWords("++ #")).toEqual([]);
  });

  it("drops stopwords from query words but keeps every other word", () => {
    expect(parseQueryWords("why is the 快取 失效")).toEqual([
      { word: "快取", terms: ["快取"] },
      { word: "失效", terms: ["失效"] },
    ]);
  });

  it("splits Markdown by level 1-3 headings outside code fences", () => {
    const sections = splitMarkdownSections("intro\n# One\nbody\n```\n# not a heading\n```\n#### deep\n## Two\nmore");
    expect(sections.map((section) => section.heading)).toEqual(["", "One", "Two"]);
    expect(sections[1]?.content).toContain("# not a heading");
  });

  it("normalizes paths and separates commit SHAs from Knowledge references", () => {
    const projects = [{ name: "Orchard", rootPath: "/work/orchard" }];
    expect(normalizePath("/work/orchard/src/Pear.ts", projects)).toBe("src/pear.ts");
    expect(normalizePath("Orchard/src/pear.ts:42", projects)).toBe("src/pear.ts");
    expect(normalizePath(".\\src\\pear.ts", projects)).toBe("src/pear.ts");
    expect(normalizeReference("src/pear.ts@abc1234", projects)).toEqual([
      { kind: "path", value: "src/pear.ts" },
      { kind: "commit", value: "abc1234" },
    ]);
    expect(normalizeReference("deadbeefcafe", projects)).toEqual([{ kind: "commit", value: "deadbeefcafe" }]);
    expect(pathMatchStrength("src/pear.ts", "src/pear.ts")).toBe(1);
    expect(pathMatchStrength("apps/web/src/pear.ts", "pear.ts")).toBe(0.8);
    expect(pathMatchStrength("src/fruit/pear.ts", "src/fruit")).toBe(0.6);
    expect(pathMatchStrength("src/apple.ts", "pear.ts")).toBe(0);
  });
});

describe("recall", () => {
  it("matches multi-keyword queries that the old whole-string LIKE could not", () => {
    const { store, root } = trackedStore();
    const target = finalize(store, root, "cache", {
      title: "Fix orchard cache invalidation",
      summary: "Invalidated the harvest cache when a tree is replanted.",
    });
    finalize(store, root, "other", { title: "Update harvest calendar", summary: "Shifted dates." });

    const result = recall(store, { q: "cache replanted invalidation" });
    expect(result.hits[0]).toMatchObject({ type: "session", id: target, title: "Fix orchard cache invalidation" });
    expect(result.hits[0]?.matchedIn).toContain("title");
    expect(result.termHits).toBeUndefined();
  });

  it("finds two-character and longer Chinese words and natural-language questions", () => {
    const { store, root } = trackedStore();
    const target = finalize(store, root, "zh", {
      title: "修正果園排程",
      summary: "排程在跨日時重複執行，改用鎖避免重複。",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: ["以資料庫鎖避免排程重複執行。"],
        verification: [],
        nextSteps: [],
      },
    });
    finalize(store, root, "zh-other", { title: "調整報表樣式", summary: "改善表格間距。" });

    expect(recall(store, { q: "排程" }).hits.map((hit) => hit.id)).toEqual([target]);
    expect(recall(store, { q: "為什麼排程會重複執行" }).hits[0]?.id).toBe(target);
  });

  it("indexes raw handoff sections and reports the matched heading", () => {
    const { store, root } = trackedStore();
    const handoffContent = [
      "# Handoff",
      "Imported notes.",
      "## Incident: pollinator queue stalled",
      "The pollinator queue stalled because the lease renewal used local time.",
      "## Unrelated",
      "Nothing to see here about trees and weather.",
    ].join("\n");
    const target = finalize(store, root, "raw", {
      title: "handoff-2026-01-01",
      summary: "Imported handoff.",
      handoffContent,
    });

    const [hit] = recall(store, { q: "pollinator lease renewal" }).hits;
    expect(hit).toMatchObject({ id: target, section: "Incident: pollinator queue stalled" });
    expect(hit?.matchedIn).toContain("raw");
    expect(hit?.excerpt).toContain("lease renewal");
    expect(hit?.excerpt.length).toBeLessThanOrEqual(222);
  });

  it("hashes normalized raw sections and gives only their earliest Session full weight", () => {
    const databasePath = join(tempDir(), "raw-content-hash.sqlite");
    const { store, root } = trackedStore(databasePath);
    const first = finalize(store, root, "raw-plan-first", {
      title: "Imported handoff archive A",
      summary: "Imported planning notes.",
      handoffContent: "# Handoff\n## Archive\nThe fictional heliotrope siphon calibration remains on the future plan.",
      completedAt: "2026-09-01T00:00:00.000Z",
    });
    const second = finalize(store, root, "raw-plan-second", {
      title: "Imported handoff archive B",
      summary: "Imported planning notes.",
      handoffContent:
        "# Handoff\n## Archive\nThe fictional heliotrope   siphon calibration remains on the future plan.",
      completedAt: "2026-09-02T00:00:00.000Z",
    });

    const result = recall(store, { q: "heliotrope siphon calibration", projectRoot: root });
    const firstHit = result.hits.find((hit) => hit.id === first);
    const secondHit = result.hits.find((hit) => hit.id === second);
    expect(firstHit).toBeDefined();
    expect(secondHit).toBeDefined();
    expect(firstHit?.score).toBeGreaterThan((secondHit?.score ?? 0) * 5);

    const database = new DatabaseSync(databasePath);
    try {
      const hashes = database
        .prepare(
          "SELECT doc_id, content_hash FROM search_chunks WHERE field = 'raw' AND heading = 'Archive' AND doc_id IN (?, ?)",
        )
        .all(first, second) as Array<{ doc_id: string; content_hash: string | null }>;
      expect(hashes).toHaveLength(2);
      expect(hashes[0]?.content_hash).toBeTruthy();
      expect(hashes[0]?.content_hash).toBe(hashes[1]?.content_hash);
    } finally {
      database.close();
    }
  });

  it("ranks Sessions and Knowledge by normalized path and damps Sessions with polluted changed files", () => {
    const { store, root } = trackedStore();
    const focused = finalize(store, root, "focused", {
      title: "Adjust pear ripeness",
      changedFiles: ["src/fruit/pear.ts"],
    });
    const polluted = finalize(store, root, "polluted", {
      title: "Read-only inventory",
      changedFiles: ["src/fruit/pear.ts", ...Array.from({ length: 79 }, (_, index) => `src/noise/file-${index}.ts`)],
    });
    const knowledge = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "pear-gotcha",
      kind: "gotcha",
      title: "Pear ripeness uses local dates",
      body: "Compare dates in the orchard time zone.",
      references: [`${root}/src/fruit/pear.ts`, "Orchard/src/fruit/pear.ts@abc1234", "abc1234"],
    });
    if (knowledge.outcome !== "knowledge_recorded") {
      throw new Error("Expected Knowledge");
    }

    const result = recall(store, { paths: [`${root}/src/fruit/pear.ts`] });
    const ids = result.hits.map((hit) => hit.id);
    expect(ids).toContain(knowledge.knowledge.id);
    expect(ids.indexOf(focused)).toBeLessThan(ids.indexOf(polluted));
    expect(result.hits.find((hit) => hit.id === knowledge.knowledge.id)).toMatchObject({
      type: "knowledge",
      kind: "gotcha",
      matchedPaths: ["src/fruit/pear.ts"],
    });
    expect(recall(store, { paths: ["pear.ts"] }).hits.map((hit) => hit.id)).toContain(focused);
    expect(recall(store, { paths: ["src/fruit"] }).hits.map((hit) => hit.id)).toContain(focused);
  });

  it("keeps the index in sync with edits, archiving, and project status", () => {
    const { store, root, projectId } = trackedStore();
    const sessionId = finalize(store, root, "edit", { title: "Prune branches" });
    expect(recall(store, { q: "grafting" }).hits).toHaveLength(0);

    store.updateSessionSummary({
      sessionId,
      idempotencyKey: "edit-summary",
      mode: "replace",
      summary: "Switched the grafting procedure.",
    });
    expect(recall(store, { q: "grafting" }).hits.map((hit) => hit.id)).toEqual([sessionId]);

    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "graft-pattern",
      kind: "pattern",
      title: "Grafting checklist",
      body: "Seal the cut.",
    });
    if (recorded.outcome !== "knowledge_recorded") {
      throw new Error("Expected Knowledge");
    }
    expect(recall(store, { q: "grafting" }).hits).toHaveLength(2);
    store.updateKnowledge({ projectRoot: root, knowledgeId: recorded.knowledge.id, status: "archived" });
    expect(recall(store, { q: "grafting" }).hits.map((hit) => hit.type)).toEqual(["session"]);

    store.updateProject(projectId, { status: "paused" });
    expect(recall(store, { q: "grafting" }).hits).toHaveLength(0);
    expect(store.recall({ q: "grafting", projectRoot: root })).toMatchObject({ outcome: "skipped" });
  });

  function seedUnlinkedGuidelines() {
    const { store, root } = trackedStore();
    for (let index = 0; index < 10; index += 1) {
      finalize(store, root, `cache-filler-${index}`, {
        title: `Compost turning ${index}`,
        summary: "Turned the compost.",
      });
    }
    const oldGuideline = finalize(store, root, "cache-old-guideline", {
      title: "Orchard cache fixed timeout guideline",
      summary: "The orchard cache must always use a fixed timeout; do not expire entries by events.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: ["Always require a fixed timeout for orchard cache entries."],
        verification: [],
        nextSteps: [],
      },
      completedAt: "2026-01-05T08:00:00.000Z",
    });
    const revisedGuideline = finalize(store, root, "cache-revised-guideline", {
      title: "Revised orchard cache fixed timeout guideline",
      summary: "The fixed timeout guideline was replaced with event-based expiration.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: ["Replace the timeout guideline with expiration on cache invalidation."],
        verification: [],
        nextSteps: [],
      },
      completedAt: "2026-01-19T08:00:00.000Z",
    });
    const ids = recall(store, { q: "orchard cache fixed timeout guideline" }).hits.map((hit) => hit.id);
    return { ids, oldGuideline, revisedGuideline };
  }

  it("returns both unlinked guideline Sessions, with the newer correction ranked below the older one", () => {
    const { ids, oldGuideline, revisedGuideline } = seedUnlinkedGuidelines();

    expect(ids).toContain(oldGuideline);
    expect(ids).toContain(revisedGuideline);
    expect(ids.indexOf(revisedGuideline)).toBeGreaterThan(ids.indexOf(oldGuideline));
  });

  // Only the ordering is expected to fail, so a missing hit cannot make this known limitation pass.
  it.fails("KNOWN LIMITATION: a later unlinked Session does not supersede a close lexical match", () => {
    const { ids, oldGuideline, revisedGuideline } = seedUnlinkedGuidelines();

    expect(ids.indexOf(revisedGuideline)).toBeLessThan(ids.indexOf(oldGuideline));
  });

  it("can trace the four candidate supersession clues through existing synthetic records", () => {
    const { store, root } = trackedStore();
    const earlier = finalize(store, root, "signal-earlier", {
      title: "Orchard cache timeout guideline",
    });
    const contradictedKnowledge = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "signal-contradicted-knowledge",
      kind: "pattern",
      title: "Synthetic fixed timeout rule",
      body: "Keep the synthetic orchard cache timeout fixed.",
      sessionId: earlier,
    });
    const supersededKnowledge = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "signal-superseded-knowledge",
      kind: "pattern",
      title: "Synthetic expiry rule",
      body: "Keep the synthetic orchard cache timeout fixed.",
      sessionId: earlier,
    });
    if (contradictedKnowledge.outcome !== "knowledge_recorded") throw new Error("Expected synthetic Knowledge");
    if (supersededKnowledge.outcome !== "knowledge_recorded") throw new Error("Expected synthetic Knowledge");

    const middle = finalize(store, root, "signal-middle", {
      title: "Orchard cache timeout guideline review",
      parentSessionId: earlier,
    });
    const later = finalize(store, root, "signal-later", {
      title: "Revised orchard cache timeout guideline",
      summary: "Replace fixed timeouts with invalidation-driven expiration.",
      parentSessionId: middle,
      contradictedKnowledgeIds: [contradictedKnowledge.knowledge.id],
    });
    const replacement = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "signal-replacement-knowledge",
      kind: "pattern",
      title: "Synthetic event expiry rule",
      body: "Expire the synthetic orchard cache when invalidation arrives.",
      sessionId: later,
      supersedesId: supersededKnowledge.knowledge.id,
    });
    if (replacement.outcome !== "knowledge_recorded") throw new Error("Expected replacement Knowledge");

    const contradictionHistory = store.getKnowledgeHistory({
      projectRoot: root,
      knowledgeId: contradictedKnowledge.knowledge.id,
    });
    const replacementHistory = store.getKnowledgeHistory({ projectRoot: root, knowledgeId: replacement.knowledge.id });
    expect(contradictionHistory.outcome === "knowledge_history" && contradictionHistory.feedback.items).toContainEqual(
      expect.objectContaining({ kind: "contradicted", sessionId: later }),
    );
    expect(
      contradictionHistory.outcome === "knowledge_history" && contradictionHistory.history.items[0]?.after,
    ).toMatchObject({ sessionId: earlier, review: { sessionId: later, reason: "contradicted" } });
    expect(
      replacementHistory.outcome === "knowledge_history" && replacementHistory.history.items[0]?.after,
    ).toMatchObject({
      sessionId: later,
      supersedesId: supersededKnowledge.knowledge.id,
    });

    const database = (store as unknown as { db: DatabaseSync }).db;
    expect(
      database
        .prepare(
          `SELECT 1 FROM session_links
           WHERE relation = 'continues' AND session_id = ? AND related_session_id = ?`,
        )
        .get(later, earlier),
    ).toBeUndefined();
    expect(
      database
        .prepare(
          `WITH RECURSIVE continuation_paths(later, earlier) AS (
             SELECT session_id, related_session_id FROM session_links WHERE relation = 'continues'
             UNION
             SELECT paths.later, links.related_session_id
             FROM continuation_paths paths
             JOIN session_links links ON links.session_id = paths.earlier AND links.relation = 'continues'
           )
           SELECT 1 FROM continuation_paths WHERE later = ? AND earlier = ?`,
        )
        .get(later, earlier),
    ).toEqual({ 1: 1 });

    const rankedIds = recall(store, { q: "orchard cache timeout guideline" }).hits.map((hit) => hit.id);
    expect(rankedIds.indexOf(later)).toBeLessThan(rankedIds.indexOf(earlier));
  });

  it("puts a Session that continues an earlier hit directly above it when it scores close enough", () => {
    const { store, root } = trackedStore();
    for (let index = 0; index < 10; index += 1) {
      finalize(store, root, `vent-filler-${index}`, {
        title: `Compost turning ${index}`,
        summary: "Turned the compost.",
      });
    }
    const plan = finalize(store, root, "vent-plan", {
      title: "Greenhouse vent motor calibration plan",
      summary: "Plan to calibrate the greenhouse vent motor before winter.",
      completedAt: "2026-01-05T08:00:00.000Z",
    });
    const done = finalize(store, root, "vent-done", {
      title: "Vent motor calibration verified",
      summary: "The calibration held after a strong wind test.",
      parentSessionId: plan,
      completedAt: "2026-01-12T08:00:00.000Z",
    });
    const weak = finalize(store, root, "vent-weak", {
      title: "Door hinge oiled",
      summary: "Oiled the greenhouse door hinge.",
      parentSessionId: plan,
      completedAt: "2026-01-13T08:00:00.000Z",
    });
    const unlinked = finalize(store, root, "vent-unlinked", {
      title: "Vent motor calibration notes",
      summary: "Notes about vent motor calibration for another greenhouse.",
      completedAt: "2026-01-14T08:00:00.000Z",
    });

    const ids = recall(store, { q: "greenhouse vent motor calibration" }).hits.map((hit) => hit.id);
    expect(ids.indexOf(done)).toBe(ids.indexOf(plan) - 1);
    expect(ids.indexOf(weak)).toBeGreaterThan(ids.indexOf(plan));
    expect(ids).toContain(unlinked);
  });

  it("puts a Knowledge item directly above its own source Session without changing scores or the hits returned", () => {
    const { store, root } = trackedStore();
    for (let index = 0; index < 10; index += 1) {
      finalize(store, root, `trellis-filler-${index}`, { title: `Seed tray ${index}`, summary: "Watered the trays." });
    }
    const source = finalize(store, root, "trellis-source", {
      title: "Trellis wire tension tuning for the north greenhouse",
      summary: "Tuned the trellis wire tension; trellis wire tension now holds through the north greenhouse wind.",
      workSummary: {
        outcomes: ["Trellis wire tension tuned."],
        scope: [],
        decisions: ["Retune trellis wire tension every spring."],
        verification: [],
        nextSteps: [],
      },
    });
    const other = finalize(store, root, "trellis-other", {
      title: "Trellis wire tension check",
      summary: "Checked the trellis wire tension once.",
    });
    const fromSource = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "trellis-knowledge",
      kind: "pattern",
      title: "Retune trellis wire tension",
      body: "Retune the trellis wire tension every spring.",
      sessionId: source,
    });
    const fromOther = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "trellis-other-knowledge",
      kind: "pattern",
      title: "Trellis wire",
      body: "A trellis wire.",
      sessionId: other,
    });
    if (fromSource.outcome !== "knowledge_recorded" || fromOther.outcome !== "knowledge_recorded") {
      throw new Error("Expected synthetic Knowledge");
    }
    const query = { q: "trellis wire tension" };
    const result = recall(store, { ...query, limit: 10 });
    const ids = result.hits.map((hit) => hit.id);
    const score = (id: string) => result.hits.find((hit) => hit.id === id)!.score;
    expect(score(source)).toBeGreaterThan(score(fromSource.knowledge.id));
    expect(ids.indexOf(fromSource.knowledge.id)).toBe(ids.indexOf(source) - 1);
    expect(ids).toEqual([fromSource.knowledge.id, source, fromOther.knowledge.id, other]);
    expect(score(other)).toBeGreaterThan(score(fromOther.knowledge.id));

    const top = recall(store, { ...query, limit: 1 }).hits.map((hit) => hit.id);
    expect(top).toEqual([source]);
  });

  it("never moves a Knowledge item next to a Session of another project", () => {
    const databasePath = join(tempDir(), "projects.sqlite");
    const { store, root } = trackedStore(databasePath);
    const otherRoot = tempDir();
    store.updateProject(store.addProject("Vineyard", otherRoot).id, { status: "tracked" });
    for (let index = 0; index < 10; index += 1) {
      finalize(store, root, `lattice-filler-${index}`, { title: `Seed tray ${index}`, summary: "Watered the trays." });
    }
    const source = finalize(store, root, "lattice-source", {
      title: "Lattice wire tension tuning",
      summary: "Tuned the lattice wire tension; lattice wire tension now holds through the wind.",
      workSummary: {
        outcomes: ["Lattice wire tension tuned."],
        scope: [],
        decisions: ["Retune lattice wire tension every spring."],
        verification: [],
        nextSteps: [],
      },
    });
    const own = finalize(store, otherRoot, "lattice-own", { title: "Vineyard maintenance", summary: "Routine." });
    const knowledge = store.recordKnowledge({
      projectRoot: otherRoot,
      idempotencyKey: "lattice-knowledge",
      kind: "pattern",
      title: "Lattice wire",
      body: "A lattice wire.",
      sessionId: own,
    });
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected synthetic Knowledge");
    const writer = new DatabaseSync(databasePath);
    writer.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(source, knowledge.knowledge.id);
    writer.close();
    const hits = recall(store, { q: "lattice wire tension" }).hits;
    expect(hits.map((hit) => hit.id)).toEqual([source, knowledge.knowledge.id]);
    expect(hits[0]!.projectId).not.toBe(hits[1]!.projectId);
  });

  it("ranks a record that answers in structured fields above a long handoff that only mentions the words in raw text", () => {
    const { store, root } = trackedStore();
    for (let index = 0; index < 10; index += 1) {
      finalize(store, root, `raw-filler-${index}`, {
        title: `Compost turning ${index}`,
        summary: "Turned the compost.",
      });
    }
    const answer = finalize(store, root, "raw-answer", {
      title: "Sprinkler valve schedule",
      summary: "The sprinkler valve schedule now opens before sunrise.",
      completedAt: "2026-02-01T08:00:00.000Z",
    });
    const handoff = finalize(store, root, "raw-handoff", {
      title: "Orchard sprinkler notes",
      summary: "Imported historical handoff notes.",
      handoffContent: "# Notes\n## Season\nThe crew asked about the valve and its schedule during the walk.",
      completedAt: "2026-02-01T08:00:00.000Z",
    });

    const ids = recall(store, { q: "orchard sprinkler valve schedule" }).hits.map((hit) => hit.id);
    expect(ids.indexOf(answer)).toBeLessThan(ids.indexOf(handoff));
    expect(ids).toContain(handoff);
  });

  it("reports per-word hit counts when a word matches nothing", () => {
    const { store, root } = trackedStore();
    finalize(store, root, "words", { title: "Irrigation timer" });

    const result = recall(store, { q: "irrigation zzyzx" });
    expect(result.hits).toHaveLength(1);
    expect(result.termHits).toEqual([
      { term: "irrigation", count: 1 },
      { term: "zzyzx", count: 0 },
    ]);
    expect(recall(store, { q: "zzyzx" })).toMatchObject({ hits: [], termHits: [{ term: "zzyzx", count: 0 }] });
  });

  it("leaves function words out of termHits and counts a Chinese run found by half its character pairs", () => {
    const { store, root } = trackedStore();
    finalize(store, root, "cjk-words", { title: "果園灌溉排程", summary: "記錄灌溉時間。" });

    // 灌溉排程表 has pairs 灌溉, 溉排, 排程, 程表: three are in the record, so the run is found, not "matched nothing".
    const result = recall(store, { q: "灌溉排程表 的 zzyzx" });
    expect(result.termHits).toEqual([
      { term: "灌溉排程表", count: 1 },
      { term: "zzyzx", count: 0 },
    ]);
  });

  it("backfills the index for data written before the search migration", () => {
    const databasePath = join(tempDir(), "legacy.sqlite");
    const { store, root } = trackedStore(databasePath);
    const sessionId = finalize(store, root, "legacy", { title: "Legacy compost notes" });
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const database = new DatabaseSync(databasePath);
    database.exec(`
      DROP TABLE search_chunks; DROP TABLE search_fts; DROP TABLE search_paths; DROP TABLE search_dirty;
      DELETE FROM schema_migrations WHERE version IN (1, 20);
    `);
    for (const { name } of database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_search_%'")
      .all() as Array<{ name: string }>) {
      database.exec(`DROP TRIGGER ${name}`);
    }
    database.close();

    const reopened = new WorkIntelligenceStore(databasePath);
    stores.push(reopened);
    expect(recall(reopened, { q: "compost" }).hits.map((hit) => hit.id)).toEqual([sessionId]);
  });
});

describe("recall by date range", () => {
  it("filters Sessions by completion and Knowledge by last update in SQL, for recall and search", () => {
    const { store, root } = trackedStore();
    const june = finalize(store, root, "june", {
      title: "Irrigation valve repair",
      completedAt: "2031-06-15T10:00:00.000Z",
    });
    const july = finalize(store, root, "july", {
      title: "Irrigation valve repair follow-up",
      completedAt: "2031-07-02T10:00:00.000Z",
    });
    const knowledge = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "valve-knowledge",
      kind: "gotcha",
      title: "Irrigation valve washers",
      body: "Replace the washer before tightening the valve.",
    });
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected knowledge");

    const ids = (range: { from?: string; to?: string }) => {
      const result = store.recall({ q: "irrigation valve", projectRoot: root, ...range }) as RecallResult;
      return result.hits.map((hit) => hit.id).sort();
    };
    expect(ids({ from: "2031-06-01", to: "2031-06-30" })).toEqual([june]);
    expect(ids({ from: "2031-07-01" })).toEqual([july]);
    // Knowledge is dated by its last update (today), so it falls inside a range that ends in 2031.
    expect(ids({ to: "2031-06-15" })).toEqual([june, knowledge.knowledge.id].sort());
    expect(ids({})).toEqual([june, july, knowledge.knowledge.id].sort());

    const searched = store.search("irrigation valve", root, { from: "2031-07-01", to: "2031-07-31" });
    expect(Array.isArray(searched) && searched.map((item) => item.session.id)).toEqual([july]);
  });
});

describe("context focus and search", () => {
  it("returns relevant Knowledge, decisions, and Sessions for a task and paths", () => {
    const { store, root } = trackedStore();
    const sessionId = finalize(store, root, "focus", {
      title: "Rework irrigation scheduler",
      summary: "Moved the irrigation scheduler to a queue.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: ["Use a durable queue for irrigation jobs."],
        verification: [],
        nextSteps: ["Retry policy for failed valves is not implemented."],
      },
      changedFiles: ["src/irrigation/scheduler.ts"],
    });
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "valve-gotcha",
      kind: "gotcha",
      title: "Irrigation valves report late",
      body: "Valve status arrives up to a minute late.",
    });

    const context = store.getContext(root, { task: "irrigation retry", paths: ["src/irrigation/scheduler.ts"] });
    if (context.outcome !== "context") {
      throw new Error("Expected context");
    }
    expect(context.relevant).toMatchObject({
      task: "irrigation retry",
      paths: ["src/irrigation/scheduler.ts"],
      knowledge: [expect.objectContaining({ title: "Irrigation valves report late" })],
      decisions: [expect.objectContaining({ sessionId, text: "Use a durable queue for irrigation jobs." })],
      sessions: [
        expect.objectContaining({ id: sessionId, openItems: ["Retry policy for failed valves is not implemented."] }),
      ],
    });

    const plain = store.getContext(root);
    expect(plain).not.toHaveProperty("relevant");
  });

  it("includes a parent Session and applied Knowledge in task context", () => {
    const { store, root } = trackedStore();
    const parentSessionId = finalize(store, root, "graft-parent", {
      title: "Cedar graft field notes",
      summary: "Recorded the initial cedar graft observations.",
    });
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "cedar-graft-guidance",
      kind: "pattern",
      title: "Cedar graft recovery guidance",
      body: "Keep the graft wrap dry during recovery.",
    });
    if (recorded.outcome !== "knowledge_recorded") {
      throw new Error("Expected Knowledge to be recorded");
    }
    const childSessionId = finalize(store, root, "graft-follow-up", {
      title: "Cedar graft recovery task",
      summary: "Applied the established cedar graft recovery guidance.",
      parentSessionId,
      appliedKnowledgeIds: [recorded.knowledge.id],
    });

    const context = store.getContext(root, { task: "cedar graft recovery" });
    if (context.outcome !== "context") {
      throw new Error("Expected context");
    }

    expect(context.relevant?.sessions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: childSessionId })]),
    );
    // Recall hits carry no links (1.8.0). The parent matches the task itself, so it is a relevant Session, and a
    // supplement never repeats one.
    expect(context.relevant?.sessions.map((hit) => hit.id)).toContain(parentSessionId);
    expect(context.relevant?.sessions.every((hit) => !("related" in hit))).toBe(true);
    expect(context.relevant?.knowledge).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: recorded.knowledge.id,
          evidence: expect.objectContaining({ confirmed: 1 }),
        }),
      ]),
    );
  });

  it("work_search ranks Sessions with the recall engine and returns digests", () => {
    const { store, root } = trackedStore();
    const sessionId = finalize(store, root, "search", {
      title: "Orchard map export",
      summary: "Exported the orchard map as SVG.",
      changedFiles: ["src/map/export.ts"],
    });
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "map-knowledge",
      kind: "pattern",
      title: "Orchard map export pattern",
      body: "Knowledge is not part of Session search.",
    });

    const results = store.search("map svg", root);
    if (!Array.isArray(results)) {
      throw new Error("Expected results");
    }
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ session: { id: sessionId, changedFilesCount: 1 }, matchedIn: "summary" });
  });
});

describe("symbol language names", () => {
  const languages = [
    { title: "C++ compiler", query: "C++" },
    { title: "C# compiler", query: "C#" },
    { title: "Rust compiler", query: "Rust" },
    { title: "F# interactive", query: "F#" },
  ];

  function languageStore() {
    const fixture = trackedStore();
    const ids = new Map(
      languages.map(({ title }) => [
        title,
        finalize(fixture.store, fixture.root, title, { title, summary: "Compiler front end notes." }),
      ]),
    );
    return { ...fixture, ids };
  }

  it("finds only the Session of the language named, for single names and with a shared word", () => {
    const { store, root, ids } = languageStore();
    for (const { title, query } of languages) {
      const result = recall(store, { projectRoot: root, q: query });
      expect(result.hits.filter((hit) => hit.type === "session").map((hit) => hit.id)).toEqual([ids.get(title)]);
      expect(result.confidence).toBe("high");
      const search = store.searchForAgent(query, root);
      if (search.outcome !== "search") throw new Error("Expected search");
      expect(search.hits.map((hit) => hit.session.id)).toEqual([ids.get(title)]);
    }
    for (const title of ["C++ compiler", "C# compiler"]) {
      const query = title;
      const result = recall(store, { projectRoot: root, q: query });
      expect(result.hits[0]).toMatchObject({ id: ids.get(title) });
      expect(result.confidence).toBe("high");
    }
  });

  it("does not rate a Session of another language as a confident match for the mixed query", () => {
    const { store, root } = trackedStore();
    finalize(store, root, "csharp", { title: "C# compiler", summary: "Compiler front end notes." });
    const result = recall(store, { projectRoot: root, q: "C++ compiler" });
    expect(result.confidence).not.toBe("high");
    const search = store.searchForAgent("C++ compiler", root);
    if (search.outcome !== "search") throw new Error("Expected search");
    expect(search.confidence).not.toBe("high");
  });

  it("separates Knowledge of different languages in recall and task context", () => {
    const { store, root } = trackedStore();
    const ids = new Map<string, string>();
    for (const title of ["C++ compiler flags", "C# compiler flags", "Rust compiler flags"]) {
      const result = store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: title,
        kind: "gotcha",
        title,
        body: "Fictional compiler flag note.",
      });
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
      ids.set(title, result.knowledge.id);
    }
    const recalled = recall(store, { projectRoot: root, q: "C# compiler flags" });
    expect(recalled.hits.find((hit) => hit.type === "knowledge")).toMatchObject({ id: ids.get("C# compiler flags") });
    expect(recalled.knowledgeConfidence).toBe("high");
    const single = recall(store, { projectRoot: root, q: "C++" });
    expect(single.hits.filter((hit) => hit.type === "knowledge").map((hit) => hit.id)).toEqual([
      ids.get("C++ compiler flags"),
    ]);

    const context = store.getContext(root, { task: "C++ compiler" });
    if (context.outcome !== "context" || !context.relevant) throw new Error("Expected a focused context.");
    expect(context.relevant.knowledge[0]).toMatchObject({ id: ids.get("C++ compiler flags") });
    const wrong = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "void-check",
      kind: "gotcha",
      title: "C++ void check",
      body: "Fictional note.",
    });
    if (wrong.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    store.updateKnowledge({ projectRoot: root, knowledgeId: wrong.knowledge.id, status: "archived" });
    expect(
      recall(store, { projectRoot: root, q: "C++" })
        .hits.filter((hit) => hit.type === "knowledge")
        .map((hit) => hit.id),
    ).toEqual([ids.get("C++ compiler flags")]);
  });

  it("finds a Session indexed before the symbol tokens existed once the migration has run", () => {
    const directory = tempDir();
    const databasePath = join(directory, "legacy.sqlite");
    const root = join(directory, "project");
    mkdirSync(root);
    const first = new WorkIntelligenceStore(databasePath);
    const project = first.addProject("Orchard", root);
    first.updateProject(project.id, { status: "tracked" });
    const target = finalize(first, root, "legacy-cpp", { title: "C++" });
    first.close();

    const db = new DatabaseSync(databasePath);
    db.exec(`
      DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_chunks WHERE doc_id = '${target}');
      DELETE FROM search_chunks WHERE doc_id = '${target}';
      DELETE FROM search_dirty;
      DELETE FROM schema_migrations WHERE version = 45;
    `);
    db.close();

    const upgraded = new WorkIntelligenceStore(databasePath);
    stores.push(upgraded);
    const result = recall(upgraded, { projectRoot: root, q: "C++" });
    expect(result.hits.map((hit) => hit.id)).toEqual([target]);
    expect(result.confidence).toBe("high");
  });
});
