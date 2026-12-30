// Which text of a Knowledge page is current after an import (#659). The truth is what the writer of each version had on
// the page (`knew`): a text somebody saved over is never shown while the text saved over it is there. No time is asked.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectPathRemap } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";

type Files = Record<string, ProjectDataExport>;
const FILES = JSON.parse(
  readFileSync(join(import.meta.dirname, "../fixtures/page-order/release-1.7.36.json"), "utf8"),
) as Files;
/** Saved, imported and exported by 1.7.36 too, by the review of #659: A saved "V" over "U" under a clock gone back. */
const CONTAINED = Object.fromEntries(
  ["A", "B"].map((name) => [
    name,
    JSON.parse(
      readFileSync(join(import.meta.dirname, `../fixtures/page-order/contained-${name}.json`), "utf8"),
    ) as ProjectDataExport,
  ]),
) as Files;
const stores: WorkIntelligenceStore[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 0, 6));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
});

const permutations = <T>(items: readonly T[]): T[][] =>
  items.length < 2
    ? [[...items]]
    : items.flatMap((item, at) =>
        permutations([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
      );
const textOf = (json: unknown) => (JSON.parse(String(json)) as Array<{ content: string }>)[0]!.content;

/**
 * A computer whose folder of the project is another than the file's, as on another system: a folder of Linux is none on
 * Windows. It is mapped at the first import, and later files follow the project's ID.
 */
function computer(path: ImportPath, opening: ProjectDataExport) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const { db } = store as unknown as { db: DatabaseSync };
  const take = (file: ProjectDataExport, remap: ProjectPathRemap[] = []) => {
    vi.advanceTimersByTime(1000);
    return importThrough(path, store, structuredClone(file), { strategy: "newer-wins", remap });
  };
  take(opening, [{ from: String(opening.tables.projects[0]!.root_path), to: resolve("/here/orchard") }]);
  for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
  const page = () =>
    db.prepare("SELECT id, version, sections_json FROM knowledge_pages").get() as Record<string, unknown>;
  return {
    take,
    /** Whether the import asked about the page. */
    asks: (file: ProjectDataExport) => take(file).conflictDetails.some(({ table }) => table === "knowledge_pages"),
    file: () => structuredClone(store.exportProjectData(everyProject(store))),
    shown: () => textOf(page().sections_json),
    history: () =>
      db
        .prepare("SELECT sections_json FROM knowledge_page_versions ORDER BY version")
        .all()
        .map((row) => textOf(row.sections_json)),
    save(content: string) {
      vi.advanceTimersByTime(1000);
      const { id, version, sections_json: json } = page();
      const [section] = JSON.parse(String(json)) as Array<{ sourceSessionIds: string[] }>;
      const sections = [{ heading: "Gate", content, sourceSessionIds: section!.sourceSessionIds }];
      const saved = store.updateKnowledgePage({ pageId: String(id), baseVersion: Number(version), sections });
      expect(saved.outcome).toBe("knowledge_page_updated");
    },
    stored: () =>
      ["knowledge_pages", "knowledge_page_versions"].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      ),
  };
}

/** Takes `files` in turn, and the last one again: what it holds in the end, and whether it asked. */
function endOf(path: ImportPath, opening: ProjectDataExport, files: readonly ProjectDataExport[]) {
  const here = computer(path, opening);
  let asked = false;
  for (const file of files) {
    const before = here.stored();
    const question = here.asks(file);
    if (question) expect(here.stored()).toEqual(before);
    asked ||= question;
  }
  const before = here.stored();
  here.take(files.at(-1)!);
  expect(here.stored()).toEqual(before);
  return { asked, shown: here.shown(), history: here.history() };
}

/** No text here was saved over by another that is here, and the orders that asked nothing end alike. */
function expectNoTextBack(ends: ReturnType<typeof endOf>[], knew: Record<string, readonly string[]>): void {
  for (const { shown, history } of ends) {
    expect(history).toContain(shown);
    expect(history.filter((text) => knew[text]!.includes(shown))).toEqual([]);
  }
  expect(new Set(ends.filter(({ asked }) => !asked).map(({ shown }) => shown)).size).toBeLessThanOrEqual(1);
}

describe("files 1.7.36 saved and exported under clocks that disagree", () => {
  const knew = { O: [], A: ["O"], B: ["O", "A"], C: ["O"] };

  it.each(IMPORT_PATHS)("put no text back that was saved over, in any of the six orders (%s)", (path) => {
    const ends = permutations(["A", "B", "C"]).map((order) =>
      endOf(
        path,
        FILES.O!,
        order.map((name) => FILES[name]!),
      ),
    );
    expectNoTextBack(ends, knew);
    expect(ends.map(({ asked }) => asked)).toEqual(ends.map(() => true));
  });

  // B is saved over A and dated before it: the page shows B there, and the version numbered last is A.
  it.each(IMPORT_PATHS)("ask where a page shows another text than the version 1.7 numbered last (%s)", (path) => {
    for (const merged of ["BC", "CB"]) {
      const { tables } = FILES[merged]!;
      const last = tables.knowledge_page_versions.find(({ version }) => version === tables.knowledge_pages[0]!.version);
      expect([textOf(tables.knowledge_pages[0]!.sections_json), textOf(last!.sections_json)]).toEqual(["B", "A"]);
      const ends = permutations(["A", "C", merged]).map((order) =>
        endOf(
          path,
          FILES.O!,
          order.map((name) => FILES[name]!),
        ),
      );
      expectNoTextBack(ends, knew);
      expect(ends.map(({ asked }) => asked)).toEqual(ends.map(() => true));
    }
  });

  it.each(IMPORT_PATHS)("ask until the page is saved again on the computer whose clock went back (%s)", (path) => {
    const [slow, apart] = [computer(path, FILES.B!), computer(path, FILES.C!)];
    const { conflictDetails } = apart.take(slow.file());
    expect(conflictDetails.find(({ table }) => table === "knowledge_pages")?.reason).toContain(
      "在另一台把要保留的內容存一次",
    );
    expect(slow.asks(apart.file())).toBe(true);
    // Saved on the other one, it asks still: nothing there says when B was saved.
    apart.save("C again");
    expect(apart.asks(slow.file())).toBe(true);
    slow.save("B again");
    expect([apart.asks(slow.file()), slow.asks(apart.file())]).toEqual([false, false]);
    expect([apart.shown(), slow.shown()]).toEqual(["B again", "B again"]);
    expect(apart.history()).toHaveLength(6);
    expect(slow.history()).toEqual(apart.history());
  });

  // B took "U" and then "V" into its history, and went on showing "U": as its last by number and by time.
  it.each(IMPORT_PATHS)("ask where a history has the text saved over the one it shows (%s)", (path) => {
    const page = CONTAINED.B!.tables.knowledge_pages[0]!;
    const versions = CONTAINED.B!.tables.knowledge_page_versions;
    const last = versions.find(({ version }) => version === page.version);
    expect([page.sections_json, last!.sections_json].map(textOf)).toEqual(["U", "U"]);
    expect(versions.map(({ sections_json }) => textOf(sections_json)).sort()).toEqual(["U", "V", "W"]);

    const [a, b] = [computer(path, CONTAINED.A!), computer(path, CONTAINED.B!)];
    expect([a.asks(b.file()), b.asks(a.file())]).toEqual([true, true]);
    expect([a.shown(), a.history()]).toEqual(["V", ["U", "V"]]);
    a.save("V");
    expect([b.asks(a.file()), a.asks(b.file())]).toEqual([false, false]);
    expect([b.shown(), a.shown(), b.history().at(-1)]).toEqual(["V", "V", "V"]);
  });

  // The answer has the words of a version the file knows, and is a version of its own.
  it.each(IMPORT_PATHS)("ask nothing about a file that was answered with an earlier text (%s)", (path) => {
    const slow = computer(path, FILES.B!);
    slow.save("A");
    const before = slow.stored();
    expect(slow.asks(FILES.B!)).toBe(false);
    expect(slow.stored()).toEqual(before);
    expect(slow.shown()).toBe("A");
  });

  it.each(IMPORT_PATHS)(
    "ask about two versions of one millisecond unless the one shown is ordered last (%s)",
    (path) => {
      const { created_at: at } = FILES.O!.tables.knowledge_page_versions[0]!;
      for (const [id, asked] of [
        ["!", true],
        ["~", false],
      ] as const) {
        const file = structuredClone(FILES.A!);
        const saved = file.tables.knowledge_page_versions.find(({ sections_json }) => textOf(sections_json) === "A")!;
        Object.assign(saved, { id, created_at: at });
        const here = computer(path, FILES.O!);
        expect(here.asks(file)).toBe(asked);
        expect(here.shown()).toBe(asked ? "O" : "A");
      }
    },
  );
});

/** The numbers of one seed. */
function random(seed: number) {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
    return Math.floor(state / 65_536) % below;
  };
}

/**
 * Up to five versions over the opening, each written by somebody who had some of the earlier ones, and a file of up to
 * four of them with all its writer had. `back`: the times are anything, and some files are numbered by them.
 */
function world(seed: number, back: boolean) {
  const next = random(seed);
  const opening = FILES.O!.tables;
  const versions = [{ text: "O", minute: 0, knew: new Set<number>() }];
  const count = 3 + next(3);
  for (let at = 1; at <= count; at += 1) {
    const knew = new Set([0]);
    for (let other = 1; other < at; other += 1)
      if (next(2) === 1) for (const id of [other, ...versions[other]!.knew]) knew.add(id);
    const minute = back ? next(7) : Math.max(...[...knew].map((id) => versions[id]!.minute)) + 1 + next(3);
    versions.push({ text: `V${at}`, minute, knew });
  }
  const template = opening.knowledge_page_versions[0]!;
  const sectionsOf = (text: string) =>
    JSON.stringify(
      (JSON.parse(String(template.sections_json)) as object[]).map((section) => ({ ...section, content: text })),
    );
  // An ID says nothing of who came first.
  const ids = versions.map((_, at) => (at === 0 ? String(template.id) : `${next(9)}-${at}`));
  const fileOf = (last: number): ProjectDataExport => {
    const held = [...versions[last]!.knew].sort((left, right) => left - right).concat(last);
    if (back && next(2) === 1)
      held.sort((l, r) => versions[l]!.minute - versions[r]!.minute || (ids[l]! < ids[r]! ? -1 : 1));
    const file = structuredClone(FILES.O!);
    file.tables.knowledge_page_versions = held.map((at, index) => ({
      ...template,
      id: ids[at]!,
      version: index + 1,
      sections_json: sectionsOf(versions[at]!.text),
      idempotency_key: at === 0 ? template.idempotency_key! : null,
      created_at: new Date(Date.parse(String(template.created_at)) + versions[at]!.minute * 60_000).toISOString(),
    }));
    Object.assign(file.tables.knowledge_pages[0]!, {
      version: held.length,
      sections_json: sectionsOf(versions[last]!.text),
    });
    return file;
  };
  const chosen = versions.map((_, at) => at).slice(1);
  while (chosen.length > 4 || (chosen.length > 3 && next(2) === 1)) chosen.splice(next(chosen.length), 1);
  const knew = Object.fromEntries(
    versions.map((version) => [version.text, [...version.knew].map((id) => versions[id]!.text)]),
  );
  return { files: chosen.map(fileOf), knew };
}

describe("histories made at random, their files in every order", () => {
  const [from, to] = (process.env.PAGE_ORDER_SEEDS ?? "1,2").split(",").map(Number) as [number, number];
  const seeds = Array.from({ length: to - from + 1 }, (_, at) => from + at);

  it.each(IMPORT_PATHS)(
    "put no text back that was saved over, whatever the clocks said (%s)",
    { timeout: 0 },
    (path) => {
      for (const seed of seeds) {
        const { files, knew } = world(seed, true);
        const ends = permutations(files).map((order) => endOf(path, FILES.O!, order));
        expectNoTextBack(ends, knew);
        for (const store of stores.splice(0)) store.close();
      }
    },
  );

  it.each(IMPORT_PATHS)(
    "ask nothing where no version is older than one its writer had (%s)",
    { timeout: 0 },
    (path) => {
      for (const seed of seeds) {
        const { files, knew } = world(seed, false);
        const ends = permutations(files).map((order) => endOf(path, FILES.O!, order));
        expectNoTextBack(ends, knew);
        expect(ends.some(({ asked }) => asked)).toBe(false);
        for (const { shown, history } of ends) expect(history.at(-1)).toBe(shown);
        for (const store of stores.splice(0)) store.close();
      }
    },
  );
});

describe("a save sent again under its key", () => {
  it.each(IMPORT_PATHS)("is the same save after an import gave the versions new numbers (%s)", (path) => {
    const [first, second] = [computer(path, FILES.O!), computer(path, FILES.O!)];
    const { store, root, source } = agentOf(stores[0]!);
    const section = (heading: string, content: string) => ({ heading, content, sourceSessionIds: [source] });
    const send = (key: string, content: string, reviewToken = tokenOf(store, root)) => {
      const request = {
        projectRoot: root,
        slug: "gates",
        idempotencyKey: key,
        reviewToken,
        upsertSections: [section("Latch", content)],
      };
      vi.advanceTimersByTime(60_000);
      return { request, saved: store.saveKnowledgePage(request) };
    };
    expect(send("one", "Dry.").saved.outcome).toBe("knowledge_page_saved");
    // Falls between the two saves of the first.
    second.save("Between");
    const { request, saved } = send("two", "Wet.");
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved", sectionChanges: { replaced: ["Latch"] } });
    const again = { outcome: "knowledge_page_saved", duplicate: true, sectionChanges: { replaced: ["Latch"] } };
    expect(store.saveKnowledgePage(request)).toMatchObject(again);
    expect(first.asks(second.file())).toBe(false);
    expect(first.history()).toEqual(["O", "O", "Between", "O"]);
    expect(store.saveKnowledgePage(request)).toMatchObject(again);
    const other = { ...request, upsertSections: [section("Latch", "Rusty.")] };
    expect(store.saveKnowledgePage(other).outcome).toBe("idempotency_conflict");
  });
});

function agentOf(store: WorkIntelligenceStore) {
  const root = store.listProjects()[0]!.rootPath;
  return { store, root, source: store.listSessions({ limit: 1 })[0]!.id };
}

function tokenOf(store: WorkIntelligenceStore, projectRoot: string): string {
  const context = store.getKnowledgePageContext({ projectRoot, slug: "gates" });
  if (context.outcome !== "knowledge_page_context" || !("reviewToken" in context)) throw new Error(context.outcome);
  return context.reviewToken;
}
