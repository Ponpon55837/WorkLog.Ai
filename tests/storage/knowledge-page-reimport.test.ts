import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let keys = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const tick = () => vi.advanceTimersByTime(1000);
const nextKey = () => `reimport-${(keys += 1)}`;

function folder(): string {
  const parent = mkdtempSync(join(tmpdir(), "wi-page-reimport-"));
  directories.push(parent);
  mkdirSync(join(parent, "apiary"));
  return canonicalizeProjectRoot(join(parent, "apiary"));
}

/** A computer of one person: the same folder and clock as the others, a database of its own. */
function computer(projectRoot: string, path: ImportPath, from?: ProjectDataExport) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const { db } = store as unknown as { db: DatabaseSync };
  const take = (file: ProjectDataExport) => {
    tick();
    return store.importProjectData(importInputThrough(path, structuredClone(file), { strategy: "newer-wins" }));
  };
  if (from) take(from);
  else store.addProject("Apiary", projectRoot);
  const { id: projectId } = db.prepare("SELECT id FROM projects").get() as { id: string };
  store.updateProject(projectId, { status: "tracked" });
  const read = () => {
    tick();
    const context = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (context.outcome !== "knowledge_page_context" || !("sessions" in context)) throw new Error(context.outcome);
    return context;
  };
  return {
    take,
    finalize(completedHour: number): string {
      tick();
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: nextKey(),
        title: "Session",
        summary: "Synthetic.",
        changedFiles: ["src/a.ts"],
        completedAt: new Date(Date.UTC(2030, 0, 1, completedHour)).toISOString(),
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result.session.id;
    },
    correctFiles(sessionId: string) {
      tick();
      store.updateSessionMetadata({ sessionId, changedFiles: ["src/b.ts"], changedFilesMode: "replace" });
    },
    request() {
      tick();
      store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG, title: "Hives", question: "Which?" });
    },
    save(content: string, source: string) {
      const { reviewToken } = read();
      tick();
      const sections = [{ heading: "Rule", content, sourceSessionIds: [source] }];
      const saved = store.saveKnowledgePage({
        projectRoot,
        slug: SLUG,
        idempotencyKey: nextKey(),
        reviewToken,
        sections,
      });
      expect(saved.outcome).toBe("knowledge_page_saved");
    },
    saveInBrowser(content: string, source: string) {
      tick();
      const { id: pageId, version: baseVersion } = db.prepare("SELECT id, version FROM knowledge_pages").get() as {
        id: string;
        version: number;
      };
      const sections = [{ heading: "Rule", content, sourceSessionIds: [source] }];
      expect(store.updateKnowledgePage({ pageId, baseVersion, sections }).outcome).toBe("knowledge_page_updated");
    },
    check(throughSessionId: string) {
      const { reviewToken } = read();
      tick();
      const checked = store.markKnowledgePageChecked({ projectRoot, slug: SLUG, reviewToken, throughSessionId });
      expect(checked.outcome).toBe("knowledge_page_checked");
    },
    file(): ProjectDataExport {
      tick();
      return structuredClone(store.exportProjectData({ projectIds: [projectId] }));
    },
    requested: () =>
      (db.prepare("SELECT update_requested_at AS at FROM knowledge_pages").get() as { at: string | null }).at,
    /** The text of the page, and the text of each version by its number. */
    texts() {
      const text = (row: unknown) =>
        (JSON.parse((row as { sections_json: string }).sections_json) as Array<{ content: string }>)[0]!.content;
      return {
        page: text(db.prepare("SELECT sections_json FROM knowledge_pages").get()),
        versions: db.prepare("SELECT sections_json FROM knowledge_page_versions ORDER BY version").all().map(text),
      };
    },
    reviewedThrough: () =>
      (db.prepare("SELECT covered_through_session_id AS id FROM knowledge_pages").get() as { id: string | null }).id,
    /** Every table as stored, less the list of imports, which gains a row whenever a file is taken. */
    stored(): Record<string, unknown[]> {
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'project_data_import_audits'")
        .all() as Array<{ name: string }>;
      return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
    },
  };
}

/**
 * Both computers wrote the page apart and hold the later text, x. The file also brings y, the earlier text, and the
 * check of a further Session. It gives x an earlier check time, because the cited Session was corrected there alone.
 */
function fileWithTheOlderText(path: ImportPath) {
  const { first, second, source } = twoComputers(path);
  first.save("Text y.", source);
  first.correctFiles(source);
  second.save("Text x.", source);
  first.take(second.file());
  const further = first.finalize(2);
  first.check(further);
  return { second, further, file: first.file() };
}

/** An update asked for on one computer, before the user rewrote the page in the browser of the other. */
function fileWithAnAnsweredRequest(path: ImportPath) {
  const { first, second, source } = twoComputers(path);
  first.save("Text y.", source);
  first.request();
  second.saveInBrowser("Text x.", source);
  return { second, file: first.file() };
}

type Computer = ReturnType<typeof computer>;

/** A page one computer opened, and a second computer that starts from its file. */
function twoComputers(path: ImportPath) {
  const projectRoot = folder();
  const first = computer(projectRoot, path);
  const source = first.finalize(1);
  first.request();
  first.save("Opening text.", source);
  return { first, second: computer(projectRoot, path, first.file()), source };
}

/** Runs `write` on a computer whose clock is `minutes` behind the others'. */
function behind(minutes: number, write: () => void) {
  const now = Date.now();
  vi.setSystemTime(now - minutes * 60_000);
  write();
  vi.setSystemTime(now + 1000);
}

/** Each takes the other's file until neither has anything new: both say `text`, as their last version does. */
function expectBothSay(text: string, first: Computer, second: Computer) {
  for (let round = 0; round < 2; round += 1) {
    first.take(second.file());
    second.take(first.file());
  }
  for (const { page, versions } of [first.texts(), second.texts()])
    expect([page, versions.at(-1)]).toEqual([text, text]);
  expect(second.texts()).toEqual(first.texts());
  for (const [target, source] of [
    [first, second],
    [second, first],
  ] as const) {
    expect(target.take(source.file())).toMatchObject({ changed: false, conflictDetails: [] });
  }
}

function expectNothingWrittenAgain(target: Computer, file: ProjectDataExport) {
  target.take(file);
  const before = target.stored();
  const { changed, additions, updates, conflicts } = target.take(file);
  const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0);
  expect([changed, total(additions), total(updates), total(conflicts)]).toEqual([false, 0, 0, 0]);
  expect(target.stored()).toEqual(before);
}

describe("the same file imported twice", () => {
  it.each(IMPORT_PATHS)("starts from a file that brings an older text, and one that brings a request (%s)", (path) => {
    for (const { second, file } of [fileWithTheOlderText(path), fileWithAnAnsweredRequest(path)]) {
      const { additions, conflictDetails } = second.take(file);
      expect(additions.knowledge_page_versions).toBe(1);
      expect(conflictDetails).toEqual([]);
      expect(second.requested()).toBeNull();
    }
  });

  it.each(IMPORT_PATHS)(
    "moves how far a page was reviewed the first time, also when it brings an older text of the page (%s)",
    (path) => {
      const { second, further, file } = fileWithTheOlderText(path);
      second.take(file);
      expect(second.reviewedThrough()).toBe(further);
    },
  );

  it.each(IMPORT_PATHS)("writes nothing the second time when it brought an older text (%s)", (path) => {
    const { second, file } = fileWithTheOlderText(path);
    expectNothingWrittenAgain(second, file);
  });

  // Passes once each request is a row of its own (migration 94): then `it.each`.
  it.fails.each(IMPORT_PATHS)("does not bring back an update request the page here answers (%s)", (path) => {
    const { second, file } = fileWithAnAnsweredRequest(path);
    expectNothingWrittenAgain(second, file);
  });
});

// The number of a version follows its creation time, and the page's text does not: `it.each` once one order decides both.
describe("a page saved under a clock that is behind", () => {
  it.fails.each(IMPORT_PATHS)(
    "says what its last version says when both computers saved behind the opening (%s)",
    (path) => {
      const { first, second, source } = twoComputers(path);
      behind(10, () => first.save("Text y.", source));
      behind(9, () => second.save("Text x.", source));
      first.take(second.file());
      expectBothSay(first.texts().page, first, second);
    },
  );

  it.fails.each(IMPORT_PATHS)("keeps a text saved over the one it had taken from the other computer (%s)", (path) => {
    const { first, second, source } = twoComputers(path);
    first.save("Text y.", source);
    behind(10, () => second.save("Text x.", source));
    second.take(first.file());
    behind(10, () => second.save("Text over y.", source));
    expectBothSay("Text over y.", first, second);
  });

  it.fails.each(IMPORT_PATHS)("ends alike when both computers saved at one instant (%s)", (path) => {
    const { first, second, source } = twoComputers(path);
    const now = Date.now();
    first.saveInBrowser("Text y.", source);
    vi.setSystemTime(now);
    second.saveInBrowser("Text x.", source);
    first.take(second.file());
    expectBothSay(first.texts().page, first, second);
  });
});
