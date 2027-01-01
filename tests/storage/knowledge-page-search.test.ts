import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchKnowledgePages } from "../../packages/storage/src/knowledge-page-search.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Words = string[];
interface Section {
  heading: Words;
  words: Words;
}
interface Written {
  page: string;
  project: string;
  title: Words;
  sections: Section[];
  /** Minutes after the start; the newest page ranks first. */
  minute?: number;
}
interface Page extends Written {
  at: number;
}

const VOCABULARY = [
  "rotation",
  "rotor",
  "ledger",
  "signing",
  "api",
  "v2",
  "backup",
  "schedule",
  "簽章",
  "輪替",
  "排程",
  "備份還原",
  "金鑰",
  "帳冊",
  "部署流程",
  "例外",
];
const PROJECTS = ["apiary", "orchard", "meadow"];
const START = Date.UTC(2030, 0, 1);

/** Words apart from each other, so no Chinese word runs into the next one. */
const text = (words: Words) => words.join("、 ");
const matches = (word: string, words: Words) =>
  words.some((other) => other === word || (/^[a-z0-9]{4,}$/.test(word) && other.startsWith(word)));
const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const section = (heading: Words, words: Words): Section => ({ heading, words });

/** A store beside the plain list of what was written to it, so the expected answer uses no product code. */
class World {
  private readonly directory = makeTemporaryDirectory("wi-page-search-");
  private readonly projects = new Map<string, { id: string; root: string; session: string; tracked: boolean }>();
  readonly pages = new Map<string, Page>();
  private readonly ids = new Map<string, string>();
  readonly store = new WorkIntelligenceStore(":memory:");

  project(name: string, tracked = true): void {
    let project = this.projects.get(name);
    if (!project) {
      const root = join(this.directory, name);
      mkdirSync(root);
      const id = this.store.addProject(name, root).id;
      this.store.updateProject(id, { status: "tracked" });
      const finalized = this.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: name,
        title: "Source",
        summary: "Source.",
        workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected a source Session.");
      project = { id, root, session: finalized.session.id, tracked: true };
      this.projects.set(name, project);
    }
    project.tracked = tracked;
    this.store.updateProject(project.id, { status: tracked ? "tracked" : "paused" });
  }

  write(written: Written): void {
    const at = START + (written.minute ?? 0) * 60_000;
    vi.setSystemTime(at);
    const project = this.projects.get(written.project)!;
    let pageId = this.ids.get(written.page);
    if (!pageId) {
      const requested = this.store.requestKnowledgePageUpdate({
        projectRoot: project.root,
        slug: written.page,
        title: "Unwritten",
        question: "What?",
      });
      if (requested.outcome !== "knowledge_page_update_requested") throw new Error("Expected a page.");
      pageId = requested.page.id;
      this.ids.set(written.page, pageId);
    }
    const updated = this.store.updateKnowledgePage({
      pageId,
      title: text(written.title),
      sections: written.sections.map((entry) => ({
        heading: text(entry.heading),
        content: text(entry.words),
        sourceSessionIds: [project.session],
      })),
    });
    if (updated.outcome !== "knowledge_page_updated") throw new Error(`Expected an update: ${updated.outcome}`);
    this.pages.set(written.page, { ...written, at });
  }

  /** Voids or restores the one source the project's pages cite. */
  voidSource(name: string, voided: boolean): void {
    this.store.setSessionVoid({ sessionId: this.projects.get(name)!.session, voided, reason: "Recorded twice." });
  }

  remove(page: string): void {
    this.store.deleteKnowledgePage(this.ids.get(page)!);
    this.pages.delete(page);
    this.ids.delete(page);
  }

  isTracked(name: string): boolean {
    return this.projects.get(name)!.tracked;
  }

  db(): DatabaseSync {
    return (this.store as unknown as { db: DatabaseSync }).db;
  }

  search(query: Words, budget?: number) {
    return searchKnowledgePages(this.db(), query.join(" "), budget);
  }

  /** The rows of an answer as `page^` (top) and `page#index`. */
  rows(query: Words): string[] {
    const names = new Map([...this.ids].map(([page, id]) => [id, page]));
    return this.search(query).items.flatMap((item) => [
      ...(item.titleMatched ? [`${names.get(item.pageId)}^`] : []),
      ...item.sections.map((entry) => `${names.get(item.pageId)}#${entry.index}`),
    ]);
  }

  /** The pages a search may read, in (project id, slug) order: the order a cut read follows. */
  private readable(): Page[] {
    return [...this.pages.values()]
      .filter((page) => this.isTracked(page.project))
      .sort(
        (a, b) => order(this.projects.get(a.project)!.id, this.projects.get(b.project)!.id) || order(a.page, b.page),
      );
  }

  private expected(query: Words, scanned: number) {
    const readable = this.readable();
    const found = readable.slice(0, scanned).flatMap((page) => {
      const own = page.sections.map(
        (entry) => query.filter((word) => matches(word, [...entry.heading, ...entry.words])).length,
      );
      const units = [page.title, ...page.sections.map((entry) => [...entry.heading, ...entry.words])];
      if (!query.every((word) => units.some((words) => matches(word, words)))) return [];
      const titleMatched = query.every((word) => matches(word, page.title));
      const rows = own
        .map((count, index) => ({ count, index }))
        .filter(({ count }) => count > 0)
        .sort((a, b) => b.count - a.count || a.index - b.index)
        .map(({ index }) => index);
      const shown = rows.slice(0, titleMatched ? 1 : 2);
      return [{ page, titleMatched, best: Math.max(0, ...own), rows: shown, moreRows: rows.length - shown.length }];
    });
    const items = found
      .sort(
        (a, b) =>
          Number(b.titleMatched) - Number(a.titleMatched) ||
          b.best - a.best ||
          b.page.at - a.page.at ||
          order(this.ids.get(a.page.page)!, this.ids.get(b.page.page)!),
      )
      .slice(0, 5)
      .map(({ page, titleMatched, rows, moreRows }) => ({
        page: page.page,
        project: page.project,
        titleMatched,
        rows,
        moreRows,
      }));
    return { items, morePages: scanned === readable.length ? found.length - items.length : 0 };
  }

  /**
   * Fails unless the answer is the truth of some number of pages read between "every text split" and "none split",
   * which bound what a budget lets the read do.
   */
  check(query: Words, budget?: number): void {
    const names = new Map([...this.ids].map(([page, id]) => [id, page]));
    const chars = new Map(
      (
        this.db().prepare("SELECT id, length(title) + length(sections_json) AS chars FROM knowledge_pages").all() as {
          id: string;
          chars: number;
        }[]
      ).map((row) => [names.get(row.id)!, row.chars]),
    );
    const readable = this.readable();
    const reach = (costOf: (length: number) => number) => {
      let used = 0;
      const at = readable.findIndex((page) => {
        if (used >= (budget ?? Infinity)) return true;
        used += costOf(chars.get(page.page)!);
        return false;
      });
      return at < 0 ? readable.length : at;
    };
    const least = reach((length) => 256 + length * 13);
    const most = reach((length) => 256 + length);
    const answer = this.search(query, budget);
    const seen = {
      items: answer.items.map((item) => ({
        page: names.get(item.pageId),
        project: item.projectName,
        titleMatched: item.titleMatched,
        rows: item.sections.map((entry) => entry.index),
        moreRows: item.moreSections ?? 0,
      })),
      morePages: answer.morePages ?? 0,
    };
    let agreed = false;
    let complete = false;
    for (let scanned = most; scanned >= least && !agreed; scanned -= 1) {
      agreed = JSON.stringify(seen) === JSON.stringify(this.expected(query, scanned));
      complete = scanned === readable.length;
    }
    expect(agreed, `${query.join(" ")} (budget ${budget}): ${JSON.stringify(seen)}`).toBe(true);
    if (budget === undefined) expect(answer.completeness.state).toBe("complete");
    else if (!complete) expect(answer.completeness.state).toBe("partial");
    for (const item of answer.items) {
      const page = this.pages.get(names.get(item.pageId)!)!;
      expect(item.version).toBeGreaterThan(0);
      for (const entry of item.sections) {
        const inText = query.filter((word) => matches(word, page.sections[entry.index]!.words));
        if (inText.length > 0)
          expect(
            inText.some((word) => entry.excerpt.toLowerCase().includes(word)),
            entry.excerpt,
          ).toBe(true);
        if (inText.length > 0)
          expect(
            Math.min(...inText.map((word) => entry.excerpt.toLowerCase().indexOf(word)).filter((at) => at >= 0)),
            entry.excerpt,
          ).toBeLessThanOrEqual(17);
        expect(entry.excerpt.length).toBeLessThanOrEqual(162);
      }
    }
  }

  close(): void {
    this.store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}

let world: World;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  world = new World();
  world.project("apiary");
  world.project("orchard");
});

afterEach(() => {
  world.close();
  vi.useRealTimers();
});

const write = (page: string, title: Words, sections: Section[], extra: Partial<Written> = {}) =>
  world.write({ page, project: "apiary", title, sections, ...extra });

describe("Knowledge page search", () => {
  it("finds a word that is only in the text of a section", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"]), section(["部署流程"], ["簽章", "輪替"])]);
    expect(world.rows(["簽章"])).toEqual(["p1#1"]);
  });

  it("opens at the top for a word only in the title, and finds one only in a heading", () => {
    write("p1", ["簽章"], [section(["金鑰"], ["api"])]);
    expect(world.rows(["簽章"])).toEqual(["p1^"]);
    expect(world.rows(["金鑰"])).toEqual(["p1#0"]);
  });

  it("matches Latin words of four letters by their start, shorter ones whole", () => {
    write("p1", ["ledger"], [section(["例外"], ["rotation"])]);
    expect(world.rows(["rota"])).toEqual(["p1#0"]);
    expect(world.rows(["rot"])).toEqual([]);
  });

  it("wants every word, each within one text, spread over the title and sections", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"]), section(["金鑰"], ["backup"])]);
    expect(world.rows(["ledger", "backup"])).toEqual(["p1#1"]);
    expect(world.rows(["ledger", "schedule"])).toEqual([]);
  });

  it("wants every piece of one word in the same text", () => {
    // A Chinese word is read as overlapping pairs, a hyphenated one as its parts.
    write("p1", ["ledger"], [section(["例外"], ["備份", "份還", "write"]), section(["金鑰"], ["還原", "ahead"])]);
    expect(world.search(["備份還原"]).items).toEqual([]);
    expect(world.search(["write-ahead"]).items).toEqual([]);
    write("p2", ["ledger"], [section(["例外"], ["api"]), section(["金鑰"], ["備份還原", "write-ahead"])]);
    expect(world.rows(["備份還原", "write-ahead"])).toEqual(["p2#1"]);
  });

  it("names the project of two pages with one title, the newest first", () => {
    write("p1", ["金鑰"], [section(["例外"], ["輪替"])]);
    write("p2", ["金鑰"], [section(["例外"], ["輪替"])], { project: "orchard", minute: 1 });
    expect(world.rows(["輪替"])).toEqual(["p2#0", "p1#0"]);
    expect(world.search(["輪替"]).items.map((item) => item.projectName)).toEqual(["orchard", "apiary"]);
  });

  it("lists the best two sections, and one beside a title match", () => {
    write(
      "p1",
      ["ledger"],
      [section(["例外"], ["api"]), section(["金鑰"], ["api", "backup"]), section(["帳冊"], ["backup"])],
    );
    expect(world.rows(["api", "backup"])).toEqual(["p1#1", "p1#0"]);
    write("p2", ["api"], [section(["例外"], ["api"]), section(["金鑰"], ["api"])], { minute: 1 });
    expect(world.rows(["api"])).toEqual(["p2^", "p2#0", "p1#0", "p1#1"]);
  });

  it("answers from the current version only", () => {
    write("p1", ["金鑰"], [section(["例外"], ["簽章"])]);
    write("p1", ["帳冊"], [section(["例外"], ["api"])], { minute: 1 });
    expect(world.rows(["簽章"])).toEqual([]);
    expect(world.rows(["金鑰"])).toEqual([]);
    expect(world.rows(["帳冊"])).toEqual(["p1^"]);
  });

  it("leaves out unwritten, deleted and untracked pages", () => {
    write("p1", ["金鑰"], [section(["例外"], ["api"])]);
    write("p2", ["ledger"], [section(["例外"], ["api"])], { project: "orchard" });
    world.remove("p1");
    world.project("orchard", false);
    expect(world.rows(["api"])).toEqual([]);
    expect(world.search(["api"]).completeness).toEqual({ state: "complete" });
  });

  it("lists five pages, a title match before newer text matches", () => {
    for (const n of [1, 2, 3, 4, 5, 6]) write(`p${n}`, ["ledger"], [section(["例外"], ["api"])], { minute: n });
    write("p0", ["api"], [section(["例外"], ["金鑰"])]);
    expect(world.rows(["api"])).toEqual(["p0^", "p6#0", "p5#0", "p4#0", "p3#0"]);
  });

  it("says how many more pages and sections match, and nothing when all of them are listed", () => {
    const hit = (n: number) => section([`h${n}`], ["api"]);
    for (const n of [1, 2, 3, 4, 5]) write(`p${n}`, ["ledger"], [hit(1), hit(2)], { minute: n });
    const all = world.search(["api"]);
    expect(all.items).toHaveLength(5);
    expect(all).not.toHaveProperty("morePages");
    for (const item of all.items) expect(item).not.toHaveProperty("moreSections");

    write("p6", ["ledger"], [hit(1), hit(2), hit(3), section(["例外"], ["簽章"])], { minute: 6 });
    write("p7", ["api"], [hit(1), hit(2), hit(3)], { minute: 7 });
    const some = world.search(["api"]);
    expect(some.morePages).toBe(2);
    // A title match lists the page itself and one section.
    expect(some.items.map((item) => item.moreSections)).toEqual([2, 1, undefined, undefined, undefined]);
  });

  it("gives no number of further pages once its budget cut it, since it cannot know it", () => {
    for (let n = 0; n < 12; n += 1) write(`p${n}`, ["ledger"], [section(["例外"], ["api"])], { minute: n });
    // A step is less than one page costs, so the last cut answer had read eleven of the twelve.
    const answers = Array.from({ length: 80 }, (_, step) => world.search(["api"], 1 + step * 100));
    const cut = answers.filter((answer) => answer.completeness.state === "partial");
    expect(cut.at(-1)!.items).toHaveLength(5);
    for (const answer of cut) expect(answer).not.toHaveProperty("morePages");
    expect(answers.at(-1)).toMatchObject({ morePages: 7, completeness: { state: "complete" } });
  });

  it.each(["behind the records", "up to date"])("marks the pages with a source to check, kept state %s", (state) => {
    write("p1", ["ledger"], [section(["例外"], ["api"])]);
    write("p2", ["ledger"], [section(["例外"], ["api"])], { project: "orchard", minute: 1 });
    const marks = () => {
      if (state === "up to date") buildProjections(world.store);
      return world.search(["api"]).items.map((item) => item.needsReview);
    };
    expect(marks()).toEqual([undefined, undefined]);
    vi.setSystemTime(START + 60 * 60_000);
    world.voidSource("apiary", true);
    expect(marks()).toEqual([undefined, true]);
    world.voidSource("orchard", true);
    expect(marks()).toEqual([true, true]);
  });

  it("shows the part of a long section that holds the word, and says whether its heading is unique", () => {
    write(
      "p1",
      ["ledger"],
      [
        section(["金鑰"], [...Array.from({ length: 200 }, () => "例外"), "簽章"]),
        section(["帳冊"], ["api"]),
        section(["帳冊"], ["backup"]),
      ],
    );
    const [long] = world.search(["簽章"]).items[0]!.sections;
    // The word is the last thing in the section; the command menu shows only the start of the excerpt.
    expect(long!.excerpt.indexOf("簽章")).toBeGreaterThanOrEqual(0);
    expect(long!.excerpt.indexOf("簽章")).toBeLessThanOrEqual(17);
    expect(long!.headingUnique).toBe(true);
    expect(world.search(["backup"]).items[0]!.sections[0]!.headingUnique).toBe(false);
  });

  it("answers empty and complete for a query with no words left", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"])]);
    for (const query of ["the of", "——，。"]) {
      expect(searchKnowledgePages(world.db(), query)).toEqual({
        outcome: "knowledge_page_search",
        items: [],
        completeness: { state: "complete" },
      });
    }
  });

  it("matches what only folding or a mapped name makes equal", () => {
    write("p1", ["ledger"], [section(["例外"], ["ＲＯＴＡＴＩＯＮ", "C++", "Σίγμας"])]);
    for (const query of ["rotation", "c++", "cplus", "σίγμας"]) expect(world.rows([query])).toEqual(["p1#0"]);
  });

  it("reads stored text written with \\u escapes", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"])]);
    world
      .db()
      .prepare("UPDATE knowledge_pages SET sections_json = ?")
      .run('[{"heading":"h","content":"\\u7c3d\\u7ae0","sourceSessionIds":[]}]');
    expect(world.rows(["簽章"])).toEqual(["p1#0"]);
  });

  it("stops past its budget and says so, keeping what it found", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"])]);
    write("p2", ["ledger"], [section(["例外"], ["api"])], { minute: 1 });
    expect(world.search(["api"], 1)).toMatchObject({
      items: [{ titleMatched: false }],
      completeness: { state: "partial", reason: "work_budget", unresumable: { window: "knowledgePages.search" } },
    });
    const nothing = world.search(["zebra"], 1);
    expect(nothing.items).toEqual([]);
    expect(nothing.completeness.state).toBe("partial");
  });

  it("is complete when the budget runs out on the last page", () => {
    write("p1", ["ledger"], [section(["例外"], ["api"])]);
    expect(world.search(["api"], 1).completeness).toEqual({ state: "complete" });
  });
});

describe("Knowledge page search against the written history", () => {
  function random(seed: number) {
    let state = seed * 2654435761;
    return (limit: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
    };
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("agrees after every change of history %i", (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
    const words = (most: number) => Array.from({ length: 1 + next(most) }, () => pick(VOCABULARY));
    const fresh = () => section([pick(VOCABULARY), `h${next(1_000_000)}`], words(next(8) === 0 ? 300 : 5));
    world.project("meadow");
    let minute = 0;
    for (let step = 0; step < 25; step += 1) {
      minute += next(2);
      const writable = [...world.pages.values()].filter((page) => world.isTracked(page.project));
      const kind = next(10);
      if (kind === 0) {
        const name = pick(PROJECTS);
        world.project(name, !world.isTracked(name));
      } else if (kind === 1 && writable.length > 0) world.remove(pick(writable).page);
      else if (kind < 6 && writable.length > 0) {
        const page = pick(writable);
        const sections = [...page.sections];
        const at = next(sections.length);
        const edit = next(5);
        let title = page.title;
        if (edit === 0) title = words(2);
        else if (edit === 1) sections.push(...sections.splice(at, 1));
        else if (edit === 2) sections[at] = section(sections[at]!.heading, words(5));
        else if (edit === 3 && sections.length > 1) sections.splice(at, 1);
        else if (sections.length < 8) sections.splice(at, 0, fresh());
        world.write({ ...page, title, sections, minute });
      } else {
        const open = PROJECTS.filter((name) => world.isTracked(name));
        if (open.length > 0)
          write(`p${step}`, words(2), Array.from({ length: 1 + next(5) }, fresh), { project: pick(open), minute });
      }
      for (let index = 0; index < 3; index += 1) {
        const query = [
          ...new Set(words(3).map((word) => (/^[a-z]{5,}$/.test(word) && next(3) === 0 ? word.slice(0, 4) : word))),
        ];
        world.check(query, index === 2 ? 500 + next(12_000) : undefined);
      }
    }
  });
});
