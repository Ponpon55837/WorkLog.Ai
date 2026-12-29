// 1.7 stored the clock's time of a save as it was, so a version can be older than the one it replaced.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { exportOf17 } from "../helpers/export-of-17.js";
import { everyProject } from "../helpers/every-project.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";

const SAMPLE_46 = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const FIRST = "2026-12-02T14:48:41.692Z";
const WENT_BACK = "2026-12-02T13:48:41.696Z";
const BETWEEN = Date.parse("2026-12-02T14:20:00.000Z");
const stores: WorkIntelligenceStore[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 5));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
});

function computer(databasePath: string, path: ImportPath) {
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: `${databasePath}-backups` } });
  stores.push(store);
  const { db } = store as unknown as { db: DatabaseSync };
  const text = (row: unknown) =>
    (JSON.parse((row as { sections_json: string }).sections_json) as Array<{ content: string }>)[0]!.content;
  return {
    take: (file: ProjectDataExport) => importThrough(path, store, structuredClone(file), { strategy: "newer-wins" }),
    file: () => structuredClone(store.exportProjectData(everyProject(store))),
    save(content: string) {
      for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
      const page = db.prepare("SELECT id, version, sections_json FROM knowledge_pages").get() as {
        id: string;
        version: number;
        sections_json: string;
      };
      const [section] = JSON.parse(page.sections_json) as Array<{ heading: string; sourceSessionIds: string[] }>;
      const { heading, sourceSessionIds } = section!;
      const sections = [{ heading, content, sourceSessionIds }];
      const saved = store.updateKnowledgePage({ pageId: page.id, baseVersion: page.version, sections });
      expect(saved.outcome).toBe("knowledge_page_updated");
    },
    page: () => text(db.prepare("SELECT sections_json FROM knowledge_pages").get()),
    versions: () =>
      db
        .prepare("SELECT created_at, sections_json FROM knowledge_page_versions ORDER BY version")
        .all()
        .map((row) => ({ at: row.created_at as string, text: text(row) })),
  };
}

/** The sample 1.7 left, its second save an hour before its first: upgraded in place, and the file 1.7 wrote of it. */
function upgradedFrom17(path: ImportPath) {
  const { databasePath, directory } = copySample(SAMPLE_46);
  const raw = new DatabaseSync(databasePath);
  raw.prepare("UPDATE knowledge_page_versions SET created_at = ? WHERE version = 2").run(WENT_BACK);
  const file = exportOf17(raw);
  raw.close();
  const upgraded = computer(databasePath, path);
  expect(upgraded.versions().map(({ at }) => at)).toEqual([FIRST, WENT_BACK]);
  let others = 0;
  const other = () => computer(join(directory, `other-${(others += 1)}.sqlite`), path);
  return { upgraded, file, other };
}

/** The same file as 1.7 wrote it before the second save. */
function beforeTheSecondSave(file: ProjectDataExport): ProjectDataExport {
  const earlier = structuredClone(file);
  const versions = earlier.tables.knowledge_page_versions;
  const first = versions.find(({ version }) => version === 1)!;
  earlier.tables.knowledge_page_versions = [first];
  const [page] = earlier.tables.knowledge_pages;
  Object.assign(page!, { version: 1, sections_json: first.sections_json, updated_at: first.created_at });
  return earlier;
}

type Computer = ReturnType<typeof computer>;

function expectQuestion(target: Computer, source: Computer) {
  const before = [target.page(), target.versions()];
  expect(target.take(source.file()).conflictDetails.map(({ table }) => table)).toContain("knowledge_pages");
  expect([target.page(), target.versions()]).toEqual(before);
}

function expectAlike(one: Computer, two: Computer, text: string) {
  for (const target of [one, two]) expect([target.page(), target.versions().at(-1)!.text]).toEqual([text, text]);
  for (const [target, source] of [
    [one, two],
    [two, one],
  ] as const) {
    expect(target.take(source.file())).toMatchObject({ changed: false, conflictDetails: [] });
    expect(target.page()).toBe(text);
  }
}

describe("a page of 1.7 whose second save is older than its first", () => {
  it.each(IMPORT_PATHS)(
    "keeps the second text on both computers, and asks one that had only the first (%s)",
    (path) => {
      const { upgraded, file, other } = upgradedFrom17(path);
      const second = upgraded.page();
      const fresh = other();
      fresh.take(file);
      expectAlike(upgraded, fresh, second);

      const behindOne = other();
      behindOne.take(beforeTheSecondSave(file));
      expect(behindOne.page()).not.toBe(second);
      upgraded.take(behindOne.file());
      expect(upgraded.page()).toBe(second);
      expectQuestion(behindOne, upgraded);
      upgraded.save(second);
      behindOne.take(upgraded.file());
      expectAlike(upgraded, behindOne, second);
      // The file 1.7 left is answered.
      const held = behindOne.versions();
      expect(behindOne.take(file).conflictDetails).toEqual([]);
      expect([behindOne.page(), behindOne.versions()]).toEqual([second, held]);
    },
  );

  it.each(IMPORT_PATHS)("asks about a text saved apart, and changes nothing until it is answered (%s)", (path) => {
    const { upgraded, file, other } = upgradedFrom17(path);
    const second = upgraded.page();
    const apart = other();
    apart.take(beforeTheSecondSave(file));
    apart.save("Saved apart.");
    for (const [target, source] of [
      [upgraded, apart],
      [apart, upgraded],
    ] as const)
      expectQuestion(target, source);
    vi.advanceTimersByTime(1000);
    upgraded.save(`${second} Kept.`);
    apart.take(upgraded.file());
    upgraded.take(apart.file());
    expectAlike(upgraded, apart, `${second} Kept.`);
    expect(upgraded.versions()).toHaveLength(4);
  });

  it.each(IMPORT_PATHS)("saves the next version later than every other, whatever the clock says (%s)", (path) => {
    const { upgraded, file, other } = upgradedFrom17(path);
    const fresh = other();
    fresh.take(file);
    vi.setSystemTime(Date.parse(WENT_BACK) - 60_000);
    upgraded.save("Third text.");
    expect(upgraded.versions().at(-1)!.at).toBe("2026-12-02T14:48:41.693Z");
    vi.setSystemTime(BETWEEN);
    upgraded.save("Fourth text.");
    // The page here is still the one 1.7 left out of order.
    expectQuestion(fresh, upgraded);
    fresh.save("Fourth text.");
    fresh.take(upgraded.file());
    upgraded.take(fresh.file());
    expectAlike(upgraded, fresh, "Fourth text.");
  });
});
