import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem, AttentionKind } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { setStalenessUnitLimits } from "../../packages/storage/src/later-change-index.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

/* A hidden reminder comes back only for something about it that the user has not seen (#725). */

const FRAME = "src/hive/frame.ts";
const SLUG = "architecture";
const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];

const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

afterEach(() => {
  setStalenessUnitLimits(undefined);
  for (const store of stores.splice(0)) if (database(store).isOpen) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
});

let keys = 0;

function hive() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 8));
  const root = mkdtempSync(join(tmpdir(), "wi-reminder-"));
  roots.push(root);
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const path = join(root, "work.db");
  const open = () => {
    const opened = new WorkIntelligenceStore(path, { backup: { directory: join(root, "backups") } });
    stores.push(opened);
    return opened;
  };
  let store = open();
  const project = store.addProject("Apiary", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const tick = (seconds = 1) => vi.setSystemTime(Date.now() + seconds * 1000);
  const must = <T extends { outcome: string }, K extends string>(result: T, outcome: K) => {
    if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 300)}`);
    return result as Extract<T, { outcome: K }>;
  };

  function session(
    options: {
      files?: string[] | null;
      contradicts?: string[];
      items?: string[];
      decisions?: string[];
      verified?: boolean;
      completedAt?: string;
    } = {},
  ): string {
    tick();
    const { files = ["docs/other.md"], contradicts, items = [], decisions = [], verified = true } = options;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(keys += 1)}`,
      title: `Fictional session ${keys}`,
      summary: "Fictional work.",
      completedAt: options.completedAt ?? new Date().toISOString(),
      ...(files === null ? {} : { changedFiles: files }),
      ...(verified ? { verification: { status: "passed" as const } } : {}),
      ...(contradicts ? { contradictedKnowledgeIds: contradicts } : {}),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
        verification: [],
        nextSteps: items,
      },
    });
    return must(result, "finalized").session.id;
  }

  /** The same Session finishes further work, so it is completed again now. */
  function continued(sessionId: string, changedFiles = [FRAME, "src/hive/more.ts"]): void {
    tick(60);
    const result = store.updateSessionMetadata({ sessionId, completedAtNow: true, changedFiles });
    expect(result.outcome).toMatch(/updated/);
  }

  function rule(): string {
    tick();
    const result = store.recordKnowledge({
      projectRoot,
      idempotencyKey: `rule-${(keys += 1)}`,
      kind: "gotcha",
      appliesTo: [FRAME],
      title: "Fictional rule",
      body: "Fictional rule body.",
    });
    return must(result, "knowledge_recorded").knowledge.id;
  }

  const requestPage = () => {
    tick();
    store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  };

  function savePage(sources: string[]): void {
    tick();
    const { reviewToken } = must(store.getKnowledgePageContext({ projectRoot, slug: SLUG }), "knowledge_page_context");
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: `page-${(keys += 1)}`,
      reviewToken,
      sections: [{ heading: "Hive", content: "Fictional rule.", sourceSessionIds: sources }],
    });
    expect(saved.outcome).toMatch(/^knowledge_page/);
  }

  function writePage(sources: string[]): string {
    requestPage();
    savePage(sources);
    return (database(store).prepare("SELECT id FROM knowledge_pages").get() as { id: string }).id;
  }

  function item(kind: AttentionKind, sourceId: string): (AttentionItem & { hidden: boolean }) | undefined {
    for (const view of [undefined, "suppressed"] as const) {
      const result = must(store.getAttention({ projectId: project.id, kind, view, pageSize: 50 }), "attention");
      const found = result.items.find((candidate) => candidate.sourceId === sourceId);
      if (found) return { ...found, hidden: view === "suppressed" };
    }
    return undefined;
  }

  const hidden = (kind: AttentionKind, sourceId: string) => item(kind, sourceId)?.hidden;

  function click(seen: AttentionItem, action: "hide" | "snooze" = "hide") {
    return store.updateAttentionPreference({
      projectId: project.id,
      kind: seen.kind,
      sourceId: seen.sourceId,
      sourceRevision: seen.sourceRevision,
      expectedRevision: seen.preference!.revision,
      action,
    });
  }

  function put(kind: AttentionKind, sourceId: string, action: "hide" | "snooze" = "hide"): void {
    tick();
    must(click(item(kind, sourceId)!, action), "attention_preference");
    expect(hidden(kind, sourceId)).toBe(true);
  }

  /** The database as a release before 1.8 left it, then opened by this one. */
  function upgraded(before?: (db: DatabaseSync) => void): void {
    store.close();
    const db = new DatabaseSync(path);
    // Schema 56: the released revisions are read before migration 57 rewrites what they are taken over.
    undoMigrationsAfter(db, 56);
    before?.(db);
    db.close();
    store = open();
  }

  return {
    projectRoot,
    projectId: project.id,
    path,
    get store() {
      return store;
    },
    tick,
    must,
    session,
    continued,
    rule,
    requestPage,
    savePage,
    writePage,
    item,
    hidden,
    click,
    put,
    upgraded,
  };
}

type Hive = ReturnType<typeof hive>;

function hiddenPage(h: Hive, act: "requested" | "waiting"): [string, string] {
  const source = h.session({ files: [FRAME] });
  const page = h.writePage([source]);
  if (act === "requested") h.requestPage();
  else for (let i = 0; i < 3; i++) h.session();
  h.put("knowledge_page", page);
  return [page, source];
}

describe("a record about a hidden reminder brings it back", () => {
  it("when a cited source is voided", () => {
    const h = hive();
    const [page, source] = hiddenPage(h, "waiting");
    h.store.setSessionVoid({ sessionId: source, voided: true, reason: "Fictional reason." });
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when an update is asked for the first time", () => {
    const h = hive();
    const [page] = hiddenPage(h, "waiting");
    h.requestPage();
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when an update is asked for again after the first was answered", () => {
    const h = hive();
    const [page, source] = hiddenPage(h, "requested");
    h.savePage([source]);
    h.requestPage();
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when a cited source finishes further work after the page was written again", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    h.continued(source, [FRAME]);
    h.put("knowledge_page", page);
    h.requestPage();
    h.savePage([source]);
    expect(h.item("knowledge_page", page)).toBeUndefined();
    h.continued(source);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when an earlier finished Session arrives late with the page's files", () => {
    const h = hive();
    const [page] = hiddenPage(h, "requested");
    h.session({ files: [FRAME], completedAt: "2029-12-01T00:00:00.000Z" });
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when Sessions the user has seen finish further work on the page's files", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    const waiting = [1, 2, 3].map(() => h.session({ files: [FRAME] }));
    h.put("knowledge_page", page);
    h.tick(60);
    const context = h.must(
      h.store.getKnowledgePageContext({ projectRoot: h.projectRoot, slug: SLUG }),
      "knowledge_page_context",
    );
    h.must(
      h.store.markKnowledgePageChecked({
        projectRoot: h.projectRoot,
        slug: SLUG,
        reviewToken: context.reviewToken,
        throughSessionId: waiting[2]!,
      }),
      "knowledge_page_checked",
    );
    for (const id of waiting) h.continued(id);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it.each([true, false])(
    "when a Session the user has seen changes the rule's files again (confirmed first: %s)",
    (confirm) => {
      const h = hive();
      const knowledgeId = h.rule();
      const later = h.session({ files: [FRAME] });
      h.put("knowledge", knowledgeId);
      if (confirm) {
        h.tick(60);
        h.must(
          h.store.updateKnowledge({ projectRoot: h.projectRoot, knowledgeId, confirm: true }),
          "knowledge_updated",
        );
      }
      h.continued(later);
      expect(h.hidden("knowledge", knowledgeId)).toBe(false);
    },
  );

  it("when an earlier finished second contradiction arrives", () => {
    const h = hive();
    const knowledgeId = h.rule();
    h.tick(5);
    const early = new Date().toISOString();
    h.tick(60);
    h.session({ contradicts: [knowledgeId] });
    h.put("knowledge", knowledgeId);
    h.session({ contradicts: [knowledgeId], completedAt: early });
    expect(h.hidden("knowledge", knowledgeId)).toBe(false);
  });

  it("when the rule's scope changes", () => {
    const h = hive();
    const knowledgeId = h.rule();
    h.session({ contradicts: [knowledgeId] });
    h.put("knowledge", knowledgeId);
    h.tick();
    h.must(
      h.store.updateKnowledge({ projectRoot: h.projectRoot, knowledgeId, appliesTo: ["src/other/**"] }),
      "knowledge_updated",
    );
    expect(h.hidden("knowledge", knowledgeId)).toBe(false);
  });

  it("when a request's status changes", () => {
    const h = hive();
    h.session();
    const { request } = h.must(
      h.store.createReportSynthesisRequest({
        period: "day",
        date: "2030-01-01",
        timeZone: "UTC",
        projectId: h.projectId,
      }),
      "report_synthesis_request",
    );
    h.put("synthesis", request.id);
    h.tick();
    database(h.store)
      .prepare("UPDATE report_synthesis_requests SET status='failed', failure_reason='x', completed_at=? WHERE id=?")
      .run(new Date().toISOString(), request.id);
    expect(h.hidden("synthesis", request.id)).toBe(false);
  });

  it("while a voided item does not count as one that was seen", () => {
    const h = hive();
    const first = h.session({ items: ["a"] });
    h.session({ items: ["b"] });
    h.store.setSessionVoid({ sessionId: first, voided: true, reason: "Fictional reason." });
    h.put("outstanding", h.projectId);
    h.upgraded();
    h.store.setSessionVoid({ sessionId: first, voided: false });
    expect(h.hidden("outstanding", h.projectId)).toBe(false);
  });
});

describe("a choice is taken only for what is on screen", () => {
  function refused(h: Hive, seen: AttentionItem): void {
    expect(() => h.click(seen)).toThrow("conflict");
  }

  it("refuses when an item was added", () => {
    const h = hive();
    h.session({ items: ["a"] });
    const seen = h.item("outstanding", h.projectId)!;
    h.session({ items: ["b"] });
    refused(h, seen);
  });

  it("refuses when an update was asked for again", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    h.requestPage();
    const seen = h.item("knowledge_page", page)!;
    h.savePage([source]);
    h.requestPage();
    refused(h, seen);
  });

  it("refuses when a Session on screen changed the rule's files again", () => {
    const h = hive();
    const knowledgeId = h.rule();
    const later = h.session({ files: [FRAME] });
    const seen = h.item("knowledge", knowledgeId)!;
    h.continued(later);
    refused(h, seen);
  });
});

describe("the same occurrence anew is a new record", () => {
  const retitle = (h: Hive, sessionId: string) => {
    h.tick();
    h.must(h.store.updateSessionTitle({ sessionId, title: `Fictional retitle ${(keys += 1)}` }), "title_updated");
  };
  const setVoided = (h: Hive, sessionId: string, voided: boolean) => {
    h.tick();
    h.must(
      h.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional reason." } : {}) }),
      "session_void_updated",
    );
  };

  it("when a source is retitled again after the page was saved over the change that was hidden", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    retitle(h, source);
    h.put("knowledge_page", page);
    h.requestPage();
    h.savePage([source]);
    retitle(h, source);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when a source is voided again after it was restored and the page saved", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    setVoided(h, source, true);
    h.put("knowledge_page", page);
    setVoided(h, source, false);
    h.requestPage();
    h.savePage([source]);
    setVoided(h, source, true);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when a source voided and restored before the page was hidden is voided again", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    setVoided(h, source, true);
    setVoided(h, source, false);
    h.put("knowledge_page", page);
    setVoided(h, source, true);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when an item that was hidden is completed and reopened", () => {
    const h = hive();
    h.session({ items: ["a"] });
    h.put("outstanding", h.projectId);
    const { id } = database(h.store).prepare("SELECT id FROM outstanding_items").get() as { id: string };
    h.tick();
    h.store.updateOutstandingItemStatus(id, "completed");
    h.tick();
    h.store.updateOutstandingItemStatus(id, "pending");
    expect(h.hidden("outstanding", h.projectId)).toBe(false);
  });

  it("when a Session is linked to a cited source after the page was hidden", () => {
    const h = hive();
    const [page, source] = hiddenPage(h, "waiting");
    const other = h.session();
    expect(h.hidden("knowledge_page", page)).toBe(true);
    h.tick();
    h.store.linkSessions({ sessionId: other, relatedSessionId: source, relation: "continues", linked: true });
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });

  it("when a record without details that was voided as it was hidden is restored", () => {
    const h = hive();
    const voided = h.session({ verified: false });
    h.session({ verified: false });
    setVoided(h, voided, true);
    h.put("metadata", h.projectId);
    setVoided(h, voided, false);
    expect(h.hidden("metadata", h.projectId)).toBe(false);
  });

  it("when a source whose change was hidden is voided", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    retitle(h, source);
    h.put("knowledge_page", page);
    setVoided(h, source, true);
    expect(h.hidden("knowledge_page", page)).toBe(false);
  });
});

describe("choices made one after another from one read of the list", () => {
  function two(h: Hive) {
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    h.session({ items: ["a"], verified: false });
    for (let i = 0; i < 3; i++) h.session();
    const seen = [h.item("knowledge_page", page)!, h.item("outstanding", h.projectId)!] as const;
    return { source, page, seen };
  }

  it("are both taken, also after another project was written to", () => {
    const h = hive();
    const { seen } = two(h);
    h.must(h.click(seen[0]), "attention_preference");
    const other = join(dirname(h.projectRoot), "orchard");
    mkdirSync(other);
    h.store.updateProject(h.store.addProject("Orchard", other).id, { status: "tracked" });
    h.tick();
    h.must(
      h.store.finalizeSession({ projectRoot: other, idempotencyKey: "other", title: "Other", summary: "Other." }),
      "finalized",
    );
    h.must(h.click(seen[1]), "attention_preference");
  });

  it.each([
    ["a new Session about the page", (h: Hive) => void h.session({ files: [FRAME] })],
    [
      "a Session that arrives late about it",
      (h: Hive) => void h.session({ files: [FRAME], completedAt: "2029-12-01T00:00:00.000Z" }),
    ],
    [
      "a Session linked to its source",
      (h: Hive, source: string) => {
        const other = h.session({ completedAt: "2029-12-01T00:00:00.000Z" });
        h.tick();
        h.store.linkSessions({ sessionId: other, relatedSessionId: source, relation: "continues", linked: true });
      },
    ],
  ])("is refused after %s", (_label, change) => {
    const h = hive();
    const { source, seen } = two(h);
    change(h, source);
    expect(() => h.click(seen[0])).toThrow("conflict");
  });
  it("is refused after an older Session's files are found to be the page's, with nothing new completed", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    const older = h.session();
    for (let i = 0; i < 3; i++) h.session();
    const seen = h.item("knowledge_page", page)!;
    h.tick();
    h.must(h.store.updateSessionMetadata({ sessionId: older, changedFiles: [FRAME] }), "updated");
    expect(() => h.click(seen)).toThrow("conflict");
  });

  it("is refused after what it counted is gone", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    const older = h.session();
    for (let i = 0; i < 3; i++) h.session();
    h.session({ items: ["a"] });
    h.session({ items: ["b"] });
    const seenPage = h.item("knowledge_page", page)!;
    const seenItems = h.item("outstanding", h.projectId)!;
    h.tick();
    h.store.setSessionVoid({ sessionId: older, voided: true, reason: "Fictional reason." });
    expect(() => h.click(seenPage)).toThrow("conflict");
    const { id } = database(h.store).prepare("SELECT id FROM outstanding_items WHERE text = 'a'").get() as {
      id: string;
    };
    h.tick();
    h.store.updateOutstandingItemStatus(id, "completed");
    expect(() => h.click(seenItems)).toThrow("conflict");
  });
});

describe("what is stored", () => {
  it("holds no id of a record", () => {
    const h = hive();
    h.session({ items: ["a"] });
    const { id } = database(h.store).prepare("SELECT id FROM outstanding_items").get() as { id: string };
    h.put("outstanding", h.projectId);
    const { r } = database(h.store).prepare("SELECT source_revision AS r FROM attention_preferences").get() as {
      r: string;
    };
    expect(r).toMatch(/^2:[a-f0-9]{64}:[a-f0-9]{16}$/);
    expect(r).not.toContain(id.replaceAll("-", "").slice(0, 16));
  });

  it("does not leave the computer in an export", () => {
    const h = hive();
    h.session({ items: ["a"] });
    h.put("outstanding", h.projectId);
    const bundle = h.store.exportProjectData({ type: "project", projectId: h.projectId });
    expect(bundle.tables.attention_preferences.map((row) => row.source_revision)).toEqual(["0".repeat(64)]);
    h.tick();
    h.store.importProjectData({ bundle, strategy: "newer-wins" });
    expect(h.hidden("outstanding", h.projectId)).toBe(true);
  });
});

describe("a comparison that runs out of budget", () => {
  function conflicted(h: Hive): string[] {
    const rules = Array.from({ length: 40 }, () => h.rule());
    h.session({ files: [FRAME], contradicts: rules });
    for (const id of rules) h.put("knowledge", id);
    h.session({ files: [FRAME] });
    return rules;
  }
  const listed = (h: Hive, view?: "suppressed") =>
    h.must(h.store.getAttention({ projectId: h.projectId, kind: "knowledge", view, pageSize: 50 }), "attention").items;

  it.each([500, 800, 1200, 2000, 4000, 8000, 20_000])(
    "compares each hidden rule by itself when the list's budget of %i is not enough",
    (match) => {
      const h = hive();
      const rules = conflicted(h);
      setStalenessUnitLimits({ match });
      expect(listed(h).map((item) => item.sourceId)).toHaveLength(rules.length);
      expect(listed(h, "suppressed")).toEqual([]);
      const [first] = listed(h);
      expect(h.click(first!).outcome).toBe("attention_preference");
    },
  );

  it("keeps a rule hidden and counts it when it cannot be compared even by itself", () => {
    const h = hive();
    conflicted(h);
    setStalenessUnitLimits({ match: 0, history: 0 });
    expect(listed(h)).toEqual([]);
    expect(listed(h, "suppressed").map((item) => item.undetermined)).toEqual(Array(40).fill(1));
  });

  it("finds a hidden rule that is only out of date, which the list left out", () => {
    const h = hive();
    const rules = Array.from({ length: 40 }, () => h.rule());
    h.session({ files: [FRAME] });
    for (const id of rules) h.put("knowledge", id);
    h.session({ files: [FRAME] });
    setStalenessUnitLimits({ match: 500 });
    expect(listed(h)).toHaveLength(40);
  });
});

describe("Sessions nobody can place", () => {
  it("counts them the same before and after the page's position", () => {
    const h = hive();
    const cited = h.session({ files: [FRAME] });
    const unknown = h.session({ files: null });
    const page = h.writePage([cited, unknown]);
    h.requestPage();
    // Counted where the facts are read: for a reminder with a choice.
    h.put("knowledge_page", page);
    h.session({ files: ["docs/x.md"] });
    expect(h.item("knowledge_page", page)!.undetermined).toBe(1);
    h.session({ files: ["docs/x.md"], completedAt: "2029-12-31T00:00:00.000Z" });
    expect(h.item("knowledge_page", page)!.undetermined).toBe(2);
  });
});

describe("the upgrade from a release before 1.8", () => {
  function everyKind(h: Hive): Array<[AttentionKind, string]> {
    const knowledgeId = h.rule();
    const source = h.session({
      files: [FRAME],
      contradicts: [knowledgeId],
      items: ["a"],
      decisions: ["Fictional decision."],
      verified: false,
    });
    const page = h.writePage([source]);
    h.requestPage();
    h.must(
      h.store.createReportSynthesisRequest({
        period: "day",
        date: "2030-01-01",
        timeZone: "UTC",
        projectId: h.projectId,
      }),
      "report_synthesis_request",
    );
    h.store.createMetadataBackfillRequest({ projectId: h.projectId });
    const items = h.must(h.store.getAttention({ projectId: h.projectId, pageSize: 50 }), "attention").items;
    expect(new Set(items.map((item) => item.kind)).size).toBe(7);
    expect(items.some((item) => item.sourceId === page)).toBe(true);
    for (const item of items) h.put(item.kind, item.sourceId, item.kind === "outstanding" ? "snooze" : "hide");
    return items.map((item) => [item.kind, item.sourceId]);
  }

  it("keeps every hidden and snoozed reminder of all seven kinds put away", () => {
    const h = hive();
    const put = everyKind(h);
    h.upgraded();
    for (const [kind, sourceId] of put) expect([kind, h.hidden(kind, sourceId)]).toEqual([kind, true]);
    const left = database(h.store)
      .prepare("SELECT COUNT(*) AS n FROM attention_preferences WHERE source_revision NOT LIKE '2:%'")
      .get();
    expect(left).toEqual({ n: 0 });
  });

  it("runs again after it was interrupted", () => {
    const h = hive();
    const put = everyKind(h);
    let interrupted = false;
    expect(() =>
      h.upgraded((db) => {
        db.exec(`CREATE TRIGGER fictional_interruption BEFORE INSERT ON schema_migrations WHEN NEW.version = 78
          BEGIN SELECT RAISE(ABORT, 'fictional interruption'); END`);
        interrupted = true;
      }),
    ).toThrow();
    expect(interrupted).toBe(true);
    const db = new DatabaseSync(h.path);
    expect(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({ v: 56 });
    db.exec("DROP TRIGGER fictional_interruption");
    db.close();
    const store = new WorkIntelligenceStore(h.path);
    stores.push(store);
    const suppressed = h.must(
      store.getAttention({ projectId: h.projectId, view: "suppressed", pageSize: 50 }),
      "attention",
    );
    expect(suppressed.suppressedCount).toBe(put.length);
  });

  it("opens a paused project whose stored text is not JSON, leaving that choice as it was", () => {
    const h = hive();
    const source = h.session({ files: [FRAME] });
    const page = h.writePage([source]);
    for (let i = 0; i < 3; i++) h.session();
    h.session({ items: ["a"] });
    h.put("knowledge_page", page);
    h.put("outstanding", h.projectId);
    h.store.updateProject(h.projectId, { status: "paused" });
    h.upgraded((db) => db.prepare("UPDATE sessions SET verification_json = '{' WHERE id = ?").run(source));
    const rows = database(h.store)
      .prepare("SELECT kind, substr(source_revision, 1, 2) AS form FROM attention_preferences ORDER BY kind")
      .all();
    expect(rows).toEqual([
      { kind: "knowledge_page", form: expect.not.stringMatching("2:") as string },
      { kind: "outstanding", form: "2:" },
    ]);
  });
});
