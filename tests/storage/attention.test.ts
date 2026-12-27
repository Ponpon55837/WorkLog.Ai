import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem, UpdateAttentionPreference } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { AttentionService, AttentionPreferenceError } from "../../packages/storage/src/attention-service.js";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import { contradictDirectly } from "../helpers/doubt-knowledge.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";
import { buildProjections } from "../helpers/build-projections.js";

const resources: Array<{ store: WorkIntelligenceStore; root: string }> = [];

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 8, 7, 12));
  const root = mkdtempSync(join(tmpdir(), "wi-attention-"));
  const projectRoot = join(root, "orchard");
  const otherRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  mkdirSync(otherRoot);
  const databasePath = join(root, "fictional.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  buildProjections(store);
  resources.push({ store, root });
  const project = store.addProject("Orchard", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const other = store.addProject("Apiary", otherRoot);
  store.updateProject(other.id, { status: "tracked" });
  function finalize(
    key: string,
    options: {
      root?: string;
      decisions?: number;
      openItems?: string[];
      missing?: boolean;
      files?: string[];
      contradicted?: string[];
    } = {},
  ) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: options.root ?? projectRoot,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Saved fictional work.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: Array.from({ length: options.decisions ?? 0 }, (_, i) => ({
          text: `Fictional decision ${key}-${i}`,
          origin: "agent_autonomous" as const,
        })),
        verification: [],
        nextSteps: options.openItems ?? [],
      },
      ...(!options.missing ? { changedFiles: options.files ?? [], verification: { status: "passed" as const } } : {}),
      ...(options.contradicted ? { contradictedKnowledgeIds: options.contradicted } : {}),
    });
    if (result.outcome !== "finalized") throw new Error("Expected fixture Session");
    return result.session;
  }
  return { store, projectRoot, otherRoot, project, other, databasePath, finalize };
}

function firstItem(store: WorkIntelligenceStore, projectId: string, kind: AttentionItem["kind"], view?: "suppressed") {
  const result = store.getAttention({ projectId, kind, view });
  if (result.outcome !== "attention" || !result.items[0]) throw new Error("Expected a fictional pointer");
  return result.items[0];
}
function intent(item: AttentionItem, action: UpdateAttentionPreference["action"]): UpdateAttentionPreference {
  if (!item.projectId || !item.preference) throw new Error("Expected single-project preference");
  return {
    projectId: item.projectId,
    kind: item.kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference.revision,
    action,
  };
}

function seedKnowledge(
  store: WorkIntelligenceStore,
  projectId: string,
  prefix: string,
  count: number,
  options: { appliesTo?: boolean; reviewed?: number } = {},
) {
  (store as unknown as { db: DatabaseSync }).db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ? - 1)
       INSERT INTO knowledge (
         id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status,
         created_at, updated_at, applies_to_json
       )
       SELECT ? || '-' || i, ?, ? || '-' || i, 'pattern', 'Rule ' || ? || i, 'Fictional source.', '[]', '[]', 'active',
         '2026-01-01T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', '2026-02-01', '+' || i || ' minutes'),
         CASE WHEN ? THEN json_array('src/' || ? || '-' || i || '.ts') ELSE '[]' END
       FROM n`,
    )
    .run(count, prefix, projectId, prefix, prefix, options.appliesTo ? 1 : 0, prefix);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const root = (db.prepare("SELECT root_path FROM projects WHERE id = ?").get(projectId) as { root_path: string })
    .root_path;
  for (let i = 0; i < (options.reviewed ?? 0); i += 1) contradictDirectly(store, db, root, `${prefix}-${i}`);
  buildProjections(store);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const { store, root } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

describe("attention aggregate", () => {
  it("combines stored reminders while leaving source statuses unchanged", () => {
    const { store, projectRoot, project, finalize } = setup();
    const knowledge = store.recordKnowledge({
      projectRoot,
      idempotencyKey: "rule",
      kind: "gotcha",
      title: "Fictional rule",
      body: "Check source metadata.",
      appliesTo: ["src/api.ts"],
    });
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected knowledge");
    finalize("changes", {
      decisions: 2,
      openItems: ["First unresolved item", "Second unresolved item"],
      files: ["src/api.ts"],
      contradicted: [knowledge.knowledge.id],
    });
    finalize("legacy", { missing: true });
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    store.createReportSynthesisRequest({
      period: "day",
      date: "2026-09-07",
      projectId: project.id,
      idempotencyKey: "report",
    });
    store.createMetadataBackfillRequest({ projectId: project.id });
    const result = store.getAttention({ projectId: project.id, pageSize: 50 });
    expect(result.outcome).toBe("attention");
    if (result.outcome !== "attention") return;
    expect(result.groups.every((group) => group.state === "complete")).toBe(true);
    expect(new Set(result.items.map((item) => item.kind))).toEqual(
      new Set(["synthesis", "backfill", "decision", "knowledge", "knowledge_page", "outstanding", "metadata"]),
    );
    expect(result.items.find((item) => item.kind === "outstanding")?.count).toBe(2);
    expect(result.items.find((item) => item.kind === "knowledge")).toMatchObject({
      reason: "review",
      sourceId: knowledge.knowledge.id,
    });
    expect(store.listSessionDecisions().outcome === "session_decisions" && store.listSessionDecisions()).toMatchObject({
      pendingCount: 2,
    });
    expect(store.listOutstandingItems({ projectId: project.id })).toMatchObject({ pageInfo: { total: 2 } });
    expect(store.getAttention({ projectId: project.id, pageSize: 50 })).toEqual(result);
    expect(result.items.every((item) => !JSON.stringify(item).includes(projectRoot))).toBe(true);
  });

  it("re-gates global request sources and hides paused, unknown and voided data", () => {
    const { store, projectRoot, project, other, otherRoot, finalize } = setup();
    const source = finalize("visible", { decisions: 1 });
    finalize("other", { root: otherRoot, decisions: 1 });
    store.createReportSynthesisRequest({ period: "day", date: "2026-09-07", idempotencyKey: "global" });
    store.updateProject(other.id, { status: "paused" });
    const result = store.getAttention();
    expect(result.outcome).toBe("attention");
    if (result.outcome !== "attention") return;
    expect(result.items.every((item) => item.projectId !== other.id)).toBe(true);
    expect(result.items.some((item) => item.kind === "synthesis")).toBe(false);
    expect(store.getAttention({ projectId: other.id })).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(store.getAttention({ projectId: "absent" })).toMatchObject({
      outcome: "skipped",
      projectStatus: "unregistered",
    });
    store.setSessionVoid({ sessionId: source.id, voided: true, reason: "Fictional duplicate" });
    expect(store.getAttention({ projectId: project.id, kind: "decision" })).toMatchObject({ items: [], total: 0 });
    expect(store.listKnowledgePages({ projectRoot }).outcome).toBe("knowledge_pages");
  });

  it("keeps only the latest request per scope even if an older pending row remains", () => {
    const { store, project, databasePath, finalize } = setup();
    finalize("source");
    const first = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-09-07",
      projectId: project.id,
      idempotencyKey: "old",
    });
    if (first.outcome !== "report_synthesis_request") throw new Error("Expected request");
    store.cancelReportSynthesisRequest(first.request.id);
    vi.setSystemTime(Date.now() + 60_000);
    const second = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-09-07",
      projectId: project.id,
      idempotencyKey: "new",
    });
    if (second.outcome !== "report_synthesis_request") throw new Error("Expected second request");
    const db = new DatabaseSync(databasePath);
    try {
      db.prepare("UPDATE report_synthesis_requests SET status = 'pending' WHERE id = ?").run(first.request.id);
      db.prepare("UPDATE report_synthesis_requests SET status = 'completed' WHERE id = ?").run(second.request.id);
    } finally {
      db.close();
    }
    expect(store.getAttention({ kind: "synthesis" })).toMatchObject({ items: [], total: 0 });
  });

  it("returns exact matching counts separately from the bounded decision window", () => {
    const { store, finalize } = setup();
    for (let i = 0; i < 11; i++) finalize(`many-${i}`, { decisions: 20 });
    const result = store.getAttention({ kind: "decision", page: 99, pageSize: 50 });
    expect(result.outcome).toBe("attention");
    if (result.outcome !== "attention") return;
    expect(result).toMatchObject({ total: 220, minimumTotal: 220, pageInfo: { total: 200, page: 4, pageSize: 50 } });
    expect(result.groups[0]).toMatchObject({ state: "partial", total: 220, examined: 200, available: 220 });
    expect(result.items).toHaveLength(50);
    expect(new Set(result.items.map((item) => item.id)).size).toBe(50);
  });

  it("examines every Knowledge record instead of a bounded window", () => {
    const { store, projectRoot } = setup();
    store.recordKnowledge({
      projectRoot,
      idempotencyKey: "rule-0",
      kind: "pattern",
      title: "Rule 0",
      body: "Fictional source.",
    });
    // One commit for the other 200 rows: a commit per row timed out on slow Windows CI runners.
    (store as unknown as { db: DatabaseSync }).db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
      INSERT INTO knowledge (
        id, project_id, idempotency_key, kind, title, body,
        tags_json, references_json, status, created_at, updated_at, applies_to_json
      )
      SELECT 'rule-' || i, k.project_id, 'rule-' || i, k.kind, 'Rule ' || i, k.body,
        k.tags_json, k.references_json, k.status, k.created_at, k.updated_at, k.applies_to_json
      FROM knowledge k CROSS JOIN n
    `);
    buildProjections(store);
    expect(store.getAttention({ kind: "knowledge" })).toMatchObject({
      items: [],
      total: 0,
      minimumTotal: 0,
      groups: [{ state: "complete", total: 0, examined: 201, available: 201 }],
    });
  });

  it("lists the longest untouched Knowledge once a later Session changed its files", () => {
    const { store, project, finalize } = setup();
    seedKnowledge(store, project.id, "rule", 260, { appliesTo: true });
    for (let i = 0; i < 10; i++) finalize(`touch-${i}`, { files: [`src/rule-${i}.ts`] });
    const result = store.getAttention({ projectId: project.id, kind: "knowledge" });
    if (result.outcome !== "attention") throw new Error("Expected aggregate");
    expect(result.items.map((item) => item.sourceId).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `rule-${i}`).sort(),
    );
    expect(result.items.every((item) => item.reason === "stale")).toBe(true);
    expect(result.groups).toEqual([{ kind: "knowledge", state: "complete", total: 10, examined: 260, available: 260 }]);
  });

  it("lists Knowledge waiting for review no matter how far down the record list it sits", () => {
    const { store, project } = setup();
    seedKnowledge(store, project.id, "rule", 260, { reviewed: 3 });
    const result = store.getAttention({ projectId: project.id, kind: "knowledge" });
    if (result.outcome !== "attention") throw new Error("Expected aggregate");
    expect(result.items.map((item) => [item.sourceId, item.reason]).sort()).toEqual([
      ["rule-0", "review"],
      ["rule-1", "review"],
      ["rule-2", "review"],
    ]);
    expect(result.groups[0]).toMatchObject({ state: "complete", total: 3, examined: 260, available: 260 });
  });

  it("covers every tracked project when none is selected", () => {
    const { store, project, other, otherRoot, finalize } = setup();
    seedKnowledge(store, project.id, "orchard", 130, { appliesTo: true });
    seedKnowledge(store, other.id, "apiary", 130, { appliesTo: true });
    finalize("touch-orchard", { files: ["src/orchard-0.ts"] });
    finalize("touch-apiary", { root: otherRoot, files: ["src/apiary-0.ts"] });
    const result = store.getAttention({ kind: "knowledge" });
    if (result.outcome !== "attention") throw new Error("Expected aggregate");
    expect(result.items.map((item) => [item.projectId, item.sourceId]).sort()).toEqual(
      [
        [project.id, "orchard-0"],
        [other.id, "apiary-0"],
      ].sort(),
    );
    expect(result.groups[0]).toMatchObject({ state: "complete", total: 2, examined: 260, available: 260 });
  });

  it("reports partial coverage with an unknown total while staleness cannot be told", () => {
    const { store, project, finalize } = setup();
    seedKnowledge(store, project.id, "rule", 40, { appliesTo: true });
    finalize("touch", { files: ["src/rule-0.ts"] });
    const restore = withholdStaleness(store.databaseHandle);
    const result = store.getAttention({ projectId: project.id, kind: "knowledge" });
    if (result.outcome !== "attention") throw new Error("Expected aggregate");
    expect(result.items).toEqual([]);
    expect(result.total).toBeNull();
    expect(result.groups[0]).toEqual({ kind: "knowledge", state: "partial", total: null, examined: 0, available: 40 });
    restore();
    expect(store.getAttention({ projectId: project.id, kind: "knowledge" })).toMatchObject({
      total: 1,
      groups: [{ state: "complete", total: 1, examined: 40, available: 40 }],
    });
  });

  it("answers a choice on Knowledge with a conflict while its doubt cannot be told, and takes it after", () => {
    const { store, project, finalize } = setup();
    seedKnowledge(store, project.id, "rule", 1, { appliesTo: true });
    finalize("touch", { files: ["src/rule-0.ts"] });
    const listed = store.getAttention({ projectId: project.id, kind: "knowledge" });
    if (listed.outcome !== "attention") throw new Error("Expected aggregate");
    const choice = intent(listed.items[0]!, "hide");
    const restore = withholdStaleness(store.databaseHandle);
    expect(() => store.updateAttentionPreference(choice)).toThrow(
      expect.objectContaining({ name: "AttentionPreferenceError", code: "conflict" }),
    );
    restore();
    expect(store.updateAttentionPreference(choice)).toMatchObject({ outcome: "attention_preference" });
  });

  it("masks a failed source and continues to report the known coverage", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const service = new AttentionService(db, {
        checkProjectById: () => ({ allowed: false, projectStatus: "paused", canonicalRoot: "/fictional" }),
        refreshRequests: () => {},
        catchUp: () => {},
        pages: () => ({ items: [], total: 0, examined: 0, factsOf: () => new Map(), revisionsOf: () => new Map() }),
        knowledgeFacts: () => new Map(),
        knowledgeStates: () => new Map(),
        knowledgeInDoubt: () => {
          throw new Error("private SQL body secret");
        },
        knowledgeInDoubtOf: () => ({}),
      });
      const result = service.list({ kind: "knowledge" });
      expect(result).toMatchObject({
        outcome: "attention",
        total: null,
        groups: [{ kind: "knowledge", state: "failed" }],
      });
      expect(JSON.stringify(result)).not.toContain("secret");
    } finally {
      db.close();
    }
  });
});

describe("a kind whose comparison read fails", () => {
  // The list reads what a stored choice is compared by, then what the page's revisions are made of: either can fail.
  it.each([
    ["the facts of a hidden reminder", "knowledgeFacts", true],
    ["the revisions of the page", "knowledgeStates", false],
  ] as const)("leaves the list and is reported as failed when it cannot read %s", (_, broken, hidden) => {
    const { store, project } = setup();
    const item = {
      id: "fictional-knowledge",
      projectId: project.id,
      title: "Fictional knowledge",
      appliesTo: [],
      updatedAt: "2026-09-07T12:00:00.000Z",
    };
    const db = store["db"];
    if (hidden)
      db.prepare(
        `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
         VALUES ('p', ?, 'knowledge', ?, '2:fictional', 'hidden', 1, ?)`,
      ).run(project.id, item.id, item.updatedAt);
    const read = () => new Map();
    const service = new AttentionService(db, {
      checkProjectById: () => ({
        allowed: true,
        projectStatus: "tracked",
        canonicalRoot: "/fictional",
        project,
        grant: { checkoutRoot: null, followWorktrees: false },
      }),
      refreshRequests: () => {},
      catchUp: () => {},
      pages: () => ({ items: [], total: 0, examined: 0, factsOf: () => new Map(), revisionsOf: () => new Map() }),
      knowledgeInDoubt: () => ({ items: [item], available: 1 }),
      knowledgeInDoubtOf: () => ({}),
      knowledgeFacts: read,
      knowledgeStates: read,
      [broken]: () => {
        throw new Error("private SQL body secret");
      },
    });

    const result = service.list({ kind: "knowledge" });

    expect(result).toMatchObject({
      outcome: "attention",
      items: [],
      total: null,
      groups: [{ kind: "knowledge", state: "failed", total: null }],
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("attention display preferences", () => {
  it("names a decision's Session outside its target, which the revision a hidden reminder is kept by covers", () => {
    const { store, project, finalize } = setup();
    const source = finalize("source", { decisions: 1 });
    finalize("later", { openItems: ["Fictional open item"] });

    const item = firstItem(store, project.id, "decision");

    expect(item.sessionId).toBe(source.id);
    expect(item.target).toEqual({ kind: "decision", sourceId: item.sourceId, projectId: project.id });
    expect(firstItem(store, project.id, "outstanding")).not.toHaveProperty("sessionId");
  });
  it("hides, lists and restores without resolving source state, and rejects another window's stale write", () => {
    const { store, project, finalize } = setup();
    finalize("source", { decisions: 1 });
    const item = firstItem(store, project.id, "decision");
    expect(store.updateAttentionPreference(intent(item, "hide"))).toMatchObject({
      preference: { state: "hidden", revision: 1 },
    });
    expect(store.getAttention({ projectId: project.id, kind: "decision" })).toMatchObject({
      items: [],
      total: 1,
      minimumTotal: 1,
      suppressedCount: 1,
      pageInfo: { total: 0 },
    });
    expect(store.listSessionDecisions()).toMatchObject({ pendingCount: 1 });
    expect(() => store.updateAttentionPreference(intent(item, "snooze"))).toThrow(AttentionPreferenceError);
    const hidden = firstItem(store, project.id, "decision", "suppressed");
    expect(hidden.id).toBe(item.id);
    store.updateAttentionPreference(intent(hidden, "restore"));
    expect(firstItem(store, project.id, "decision").preference).toEqual({ state: "visible", revision: 2 });
  });
  it("uses server time for seven days and resurfaces a new issue even when count and latest source time match", () => {
    const { store, project, databasePath, finalize } = setup();
    finalize("source", { openItems: ["Fictional old issue"] });
    const item = firstItem(store, project.id, "outstanding");
    const saved = store.updateAttentionPreference(intent(item, "snooze"));
    expect(saved).toMatchObject({ preference: { snoozedUntil: new Date(Date.now() + 7 * 86400000).toISOString() } });
    vi.setSystemTime(Date.now() + 7 * 86400000);
    expect(firstItem(store, project.id, "outstanding").preference?.state).toBe("visible");
    const current = firstItem(store, project.id, "outstanding");
    store.updateAttentionPreference(intent(current, "hide"));
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(`INSERT INTO outstanding_items (id,source_session_id,project_id,position,text,status,created_at,updated_at,retired_at)
        SELECT 'replacement',source_session_id,project_id,position+1,'Fictional new issue','pending',created_at,updated_at,updated_at FROM outstanding_items LIMIT 1;
        UPDATE outstanding_items SET status='completed' WHERE id!='replacement';`);
    } finally {
      db.close();
    }
    const changed = firstItem(store, project.id, "outstanding");
    expect(changed.count).toBe(item.count);
    expect(changed.updatedAt).toBe(item.updatedAt);
    expect(changed.sourceRevision).not.toBe(item.sourceRevision);
    expect(changed.preference).toEqual({ revision: 2, state: "visible" });
    expect(() =>
      store.updateAttentionPreference({ ...intent(changed, "hide"), sourceRevision: item.sourceRevision }),
    ).toThrow(AttentionPreferenceError);
  });
  it("hides a Knowledge reminder from the whole list without reading every one in doubt", () => {
    const { store, project, finalize } = setup();
    seedKnowledge(store, project.id, "rule", 260, { appliesTo: true });
    finalize("touch", { files: ["src/rule-0.ts"] });
    const item = firstItem(store, project.id, "knowledge");
    expect(item.sourceId).toBe("rule-0");
    const readAll = vi.spyOn(KnowledgeDoubtReader.prototype, "inDoubt");
    expect(store.updateAttentionPreference(intent(item, "hide"))).toMatchObject({
      preference: { state: "hidden", revision: 1 },
    });
    expect(readAll).not.toHaveBeenCalled();
    expect(store.getAttention({ projectId: project.id, kind: "knowledge" })).toMatchObject({
      items: [],
      suppressedCount: 1,
    });
  });
  it("rejects a preference for Knowledge that is not in doubt", () => {
    const { store, project, finalize } = setup();
    seedKnowledge(store, project.id, "rule", 5, { appliesTo: true });
    finalize("touch", { files: ["src/rule-0.ts"] });
    const item = firstItem(store, project.id, "knowledge");
    expect(() => store.updateAttentionPreference({ ...intent(item, "hide"), sourceId: "rule-1" })).toThrow(
      AttentionPreferenceError,
    );
  });
  it("rechecks policy, source ownership and void state, and never offers preferences for a global request", () => {
    const { store, project, other, finalize } = setup();
    const source = finalize("source", { decisions: 1 });
    const item = firstItem(store, project.id, "decision");
    expect(() => store.updateAttentionPreference({ ...intent(item, "hide"), projectId: other.id })).toThrow(
      AttentionPreferenceError,
    );
    store.createReportSynthesisRequest({ period: "day", date: "2026-09-07", idempotencyKey: "global" });
    const global = store.getAttention({ kind: "synthesis" });
    if (global.outcome !== "attention") throw new Error("Expected aggregate");
    expect(global.items[0]?.preference).toBeUndefined();
    store.updateProject(project.id, { status: "paused" });
    expect(store.updateAttentionPreference(intent(item, "hide"))).toMatchObject({ outcome: "skipped" });
    store.updateProject(project.id, { status: "tracked" });
    store.setSessionVoid({ sessionId: source.id, voided: true, reason: "Fictional void" });
    expect(() => store.updateAttentionPreference(intent(item, "hide"))).toThrow(AttentionPreferenceError);
  });
  it("exports intents, restores display on import, accepts old bundles, and removes preferences on permanent deletion", () => {
    const { store, project, finalize } = setup();
    const source = finalize("source", { decisions: 1 });
    store.updateAttentionPreference(intent(firstItem(store, project.id, "decision"), "hide"));
    const bundle = store.exportProjectData({ type: "project", projectId: project.id });
    expect(bundle.tables.attention_preferences).toHaveLength(1);
    const target = new WorkIntelligenceStore(":memory:");
    const legacyTarget = new WorkIntelligenceStore(":memory:");
    try {
      expect(Object.values(target.importProjectData({ bundle }).conflicts).every((count) => count === 0)).toBe(true);
      target.updateProject(project.id, { status: "tracked" });
      expect(firstItem(target, project.id, "decision").preference).toEqual({ state: "visible", revision: 1 });
      const legacy = structuredClone(bundle);
      Reflect.deleteProperty(legacy.tables, "attention_preferences");
      expect(
        Object.values(legacyTarget.importProjectData({ bundle: legacy }).conflicts).every((count) => count === 0),
      ).toBe(true);
      store.setSessionVoid({ sessionId: source.id, voided: true, reason: "Fictional void" });
      store.deleteSession(source.id);
      expect(store.exportProjectData({ type: "project", projectId: project.id }).tables.attention_preferences).toEqual(
        [],
      );
      finalize("second", { decisions: 1 });
      store.updateAttentionPreference(intent(firstItem(store, project.id, "decision"), "hide"));
      expect(store.deleteProject(project.id, project.name).deletedCounts.attentionPreferences).toBe(1);
    } finally {
      target.close();
      legacyTarget.close();
    }
  });
});

describe("attention source fingerprints", () => {
  function execSql(databasePath: string, sql: string) {
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }

  it("changes the outstanding revision on add, update, delete and void, and stays put when nothing changes", () => {
    const { store, project, databasePath, finalize } = setup();
    const first = finalize("first", { openItems: ["Fictional first issue"] });
    const second = finalize("second", { openItems: ["Fictional second issue"] });
    const baseline = firstItem(store, project.id, "outstanding");
    expect(baseline.count).toBe(2);
    expect(firstItem(store, project.id, "outstanding").sourceRevision).toBe(baseline.sourceRevision);

    execSql(
      databasePath,
      `UPDATE outstanding_items SET updated_at = '2030-01-01T00:00:00.000Z' WHERE source_session_id = '${first.id}'`,
    );
    const updated = firstItem(store, project.id, "outstanding");
    expect(updated.count).toBe(baseline.count);
    expect(updated.updatedAt).toBe(baseline.updatedAt);
    // The time of an item is not part of what it is: the same items are nothing new.
    expect(updated.sourceRevision).toBe(baseline.sourceRevision);

    const third = finalize("third", { openItems: ["Fictional third issue"] });
    const added = firstItem(store, project.id, "outstanding");
    expect(added.count).toBe(3);
    expect(added.sourceRevision).not.toBe(updated.sourceRevision);

    execSql(databasePath, `DELETE FROM outstanding_items WHERE source_session_id = '${second.id}'`);
    const deleted = firstItem(store, project.id, "outstanding");
    expect(deleted.count).toBe(2);
    expect(deleted.sourceRevision).not.toBe(added.sourceRevision);

    store.setSessionVoid({ sessionId: third.id, voided: true, reason: "Fictional void" });
    const voided = firstItem(store, project.id, "outstanding");
    expect(voided.count).toBe(1);
    expect(voided.sourceRevision).not.toBe(deleted.sourceRevision);
  });

  it("changes the Knowledge page revision for every Session written after the position, and not on its own", () => {
    const { store, projectRoot, project, finalize } = setup();
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const cited = finalize("cited", { files: ["src/lamp.ts"] });
    const context = store.getKnowledgePageContext({ projectRoot, slug: "architecture" });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    store.saveKnowledgePage({
      projectRoot,
      slug: "architecture",
      idempotencyKey: "page",
      reviewToken: context.reviewToken,
      sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [cited.id] }],
    });
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const revision = () => firstItem(store, project.id, "knowledge_page").sourceRevision;
    const baseline = revision();
    expect(revision()).toBe(baseline);

    // An aggregate, so it also moves for a Session that turns out not to be about the page.
    finalize("unrelated", { files: ["docs/other.md"] });
    const passed = revision();
    expect(passed).not.toBe(baseline);

    const related = finalize("related", { files: ["src/lamp.ts"] });
    const added = revision();
    expect(added).not.toBe(passed);

    expect(revision()).toBe(added);

    store.setSessionVoid({ sessionId: related.id, voided: true, reason: "Fictional void" });
    const voided = revision();
    expect(voided).not.toBe(added);

    store.setSessionVoid({ sessionId: cited.id, voided: true, reason: "Fictional void" });
    store.deleteSession(cited.id);
    expect(revision()).not.toBe(voided);
  });

  it("keeps the Knowledge page revision through a diagram void when content_updated_at is NULL", () => {
    const { store, projectRoot, project, databasePath, finalize } = setup();
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const first = finalize("first");
    const diagram = store.attachDiagram({
      sessionId: first.id,
      idempotencyKey: "diagram",
      title: "Flow",
      kind: "architecture",
      formatVersion: 1,
      source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
    });
    if (diagram.outcome !== "diagram_attached") throw new Error("Expected a diagram");
    execSql(databasePath, `UPDATE sessions SET content_updated_at = NULL WHERE id = '${first.id}'`);
    const baseline = firstItem(store, project.id, "knowledge_page");

    store.setDiagramVoid({ diagramId: diagram.diagram.id, voided: true, reason: "Fictional void" });
    store.setDiagramVoid({ diagramId: diagram.diagram.id, voided: false });

    expect(firstItem(store, project.id, "knowledge_page").sourceRevision).toBe(baseline.sourceRevision);
  });
});
