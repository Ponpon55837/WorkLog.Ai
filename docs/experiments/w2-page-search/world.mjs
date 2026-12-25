// Applies the changes to a real store (`pnpm build` first) through its public methods; the prototype reads its file.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { mock } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { locate, ROW_COST, searchPages, TOKENIZE_COST } from "./model.mjs";
import { compare, inherited, landingProblem, readablePages, stateOf, truth } from "./truth.mjs";

const START = Date.UTC(2030, 0, 1);

function must(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, received ${JSON.stringify(result)}`);
  return result;
}

/** Words apart from each other, so no Chinese word runs into the next one. */
const text = (words) => words.join("、 ");

export class World {
  #directory = mkdtempSync(join(tmpdir(), "w2-page-search-"));
  #projects = new Map();
  changes = [];
  ids = new Map();
  /** Openings on a new section that took over the heading of the one found (README, limits). */
  inherited = 0;

  constructor() {
    mock.timers.enable({ apis: ["Date"], now: START });
    this.store = new WorkIntelligenceStore(join(this.#directory, "facts.db"), { backup: { directory: join(this.#directory, "backups") } });
    this.db = new DatabaseSync(join(this.#directory, "facts.db"), { readOnly: true });
  }

  get projectIds() {
    return new Map([...this.#projects].map(([name, project]) => [name, project.id]));
  }

  apply(change) {
    const at = START + (change.minute ?? 0) * 60_000 + 60_000;
    mock.timers.setTime(at);
    if (change.op === "project") {
      let project = this.#projects.get(change.project);
      if (!project) {
        const root = join(this.#directory, change.project);
        mkdirSync(root);
        project = { id: this.store.addProject(change.project, root).id, root };
        this.store.updateProject(project.id, { status: "tracked" });
        project.session = must(
          this.store.finalizeSession({
            projectRoot: root, idempotencyKey: change.project, title: "Source", summary: "Source.",
            workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
            changedFiles: [], verification: { status: "passed" },
          }),
          "finalized",
        ).session.id;
        this.#projects.set(change.project, project);
      }
      this.store.updateProject(project.id, { status: change.status });
    } else if (change.op === "delete") {
      must(this.store.deleteKnowledgePage(this.ids.get(change.page)), "knowledge_page_deleted");
    } else {
      const project = this.#projects.get(change.project);
      if (!this.ids.has(change.page))
        this.ids.set(
          change.page,
          must(
            this.store.requestKnowledgePageUpdate({ projectRoot: project.root, slug: change.page, title: "Unwritten", question: "What?" }),
            "knowledge_page_update_requested",
          ).page.id,
        );
      must(
        this.store.updateKnowledgePage({
          pageId: this.ids.get(change.page),
          title: text(change.title),
          sections: change.sections.map((section) => ({ heading: text(section.heading), content: text(section.words), sourceSessionIds: [project.session] })),
        }),
        "knowledge_page_updated",
      );
    }
    this.changes.push(change.op === "write" ? { ...change, at } : change);
  }

  state() {
    return stateOf(this.changes);
  }

  search(query, options) {
    return searchPages(this.db, query.join(" "), options);
  }

  /**
   * The differences of one search, with and without the prefilter. How many pages a budget lets it read depends on how
   * many texts it splits, so the answer must be the truth of some count between "splits all" and "splits none".
   */
  check(query, { budget, bug } = {}) {
    const names = new Map([...this.ids].map(([page, id]) => [id, page]));
    const chars = new Map(
      this.db.prepare("SELECT id, length(title) + length(sections_json) AS chars FROM knowledge_pages").all().map((row) => [names.get(row.id), row.chars]),
    );
    const state = this.state();
    const all = readablePages(state, this.projectIds);
    const reach = (costOf) => {
      let used = 0;
      const at = all.findIndex((page) => {
        if (used >= (budget ?? Infinity)) return true;
        used += costOf(chars.get(page.page));
        return false;
      });
      return at < 0 ? all.length : at;
    };
    const least = reach((length) => ROW_COST + length * (1 + TOKENIZE_COST));
    const most = reach((length) => ROW_COST + length);
    const context = { ids: this.ids, projectIds: this.projectIds };
    return [true, false].flatMap((prefilter) => {
      const answer = this.search(query, { budget, prefilter, bug });
      let first;
      for (let scanned = most; scanned >= least; scanned -= 1) {
        const problems = compare(answer, truth(state, query, { ...context, scanned }), state, query, context);
        if (problems.length === 0) return [];
        first ??= problems;
      }
      return first;
    });
  }

  /** Opens every section row of an answer read when the pages were `before`. */
  openAll(answer, before, bug) {
    const now = this.state();
    const listed = this.store.listKnowledgePages({});
    const names = new Map([...this.ids].map(([page, id]) => [id, page]));
    return answer.items.flatMap((item) =>
      item.sections.flatMap((section) => {
        const name = names.get(item.pageId);
        const live = now.pages.get(name);
        const visible = live && now.projects.get(live.project).status === "tracked" ? live : undefined;
        const landing = locate(listed.items.find((page) => page.id === item.pageId), { ...section, version: item.version }, bug);
        if (visible && inherited(landing, section, before.pages.get(name), visible)) this.inherited += 1;
        return landingProblem(landing, section, before.pages.get(name), visible) ?? [];
      }),
    );
  }

  close() {
    this.db.close();
    this.store.close();
    mock.timers.reset();
    rmSync(this.#directory, { recursive: true, force: true });
  }
}
