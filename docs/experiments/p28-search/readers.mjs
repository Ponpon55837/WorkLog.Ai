/*
 * The search readers on the prototype: the product's own `SearchRepository` (its SQL, scores and ranking) with its table
 * and index names turned to the prototype's, its synchronisation taken out, the new tie-break, the three answers of the
 * read gate and the check against the facts. So a difference to today's answers is one of the index or of these changes.
 */
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { runReadTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { catchUpForRead, projectionReadState } from "./read-gate.mjs";

const NAMES = (sql) =>
  sql
    .replaceAll("idx_search_paths_doc", "sqlite_autoindex_p28_search_paths_1")
    .replace(/\bidx_search_(chunks|paths)_/gu, "idx_p28_search_$1_")
    .replace(/\bsearch_(chunks|paths|fts)\b/gu, "p28_search_$1");

/** The connection under the prototype's names. `seen` collects the statements prepared. */
export function renamed(db, seen = []) {
  return new Proxy(db, {
    get(target, name) {
      if (name === "prepare") return (sql) => (seen.push(NAMES(sql)), target.prepare(NAMES(sql)));
      const value = target[name];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const byKey = (left, right) =>
  right.score - left.score ||
  right.doc.date.localeCompare(left.doc.date) ||
  (left.doc.type < right.doc.type ? -1 : left.doc.type > right.doc.type ? 1 : left.doc.id < right.doc.id ? -1 : 1);

/**
 * The product's index, answered with the new tie-break: what the prototype's answers are compared with. `scorePath` keeps
 * the first of a document's equally strong paths, so which path it names is the order of the rows: today the order of the
 * file list, on the new key the order of the path (finding L1). Here both read them in path order.
 */
export class Ordered extends SearchRepository {
  constructor(db, { asStored = false } = {}) {
    super(db);
    this.asStored = asStored;
  }
  scorePath(rows, queried, accumulator) {
    super.scorePath(this.asStored ? rows : rows.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), queried, accumulator);
  }
  rank(options) {
    const result = super.rank(options);
    result.ranked = this.checked(result.ranked).sort(byKey);
    return result;
  }
  checked(ranked) {
    return ranked;
  }
}

class Prototype extends Ordered {
  constructor(db, facts, state) {
    super(db);
    Object.assign(this, { facts, state });
  }
  syncIndex() {}
  /**
   * GUESS 4: behind, every ranked document is checked, before the limit: the spec says "each listed one", but checked
   * after the limit a page loses places, and `confidence`, the totals and the reserve still count what is gone.
   */
  checked(ranked) {
    if (!this.state.behind) return ranked;
    const session = this.facts.prepare("SELECT project_id FROM sessions WHERE id = ? AND voided_at IS NULL");
    const knowledge = this.facts.prepare("SELECT project_id FROM knowledge WHERE id = ?");
    return ranked.filter(({ doc }) => (doc.type === "session" ? session : knowledge).get(doc.id)?.project_id === doc.projectId);
  }
}

const EMPTY = {
  recall: () => ({ hits: [], confidence: "none", knowledgeConfidence: "none" }),
  rankKnowledge: () => ({ totals: {}, hits: [], termHits: [] }),
  weighted: () => ({ items: [] }),
};

export function createReaders(db, { projection, catchUp, fault, seen = [], beforeRead }) {
  /** The attempt outside a transaction, then the state and every read in one snapshot. */
  function read(kind, projectId, act) {
    const ended = catchUpForRead(db, [projection], { ...catchUp, fault });
    beforeRead?.();
    return runReadTransaction(db, () => {
      const ids = projectId ? [projectId] : db.prepare("SELECT id FROM projects WHERE status = 'tracked'").all().map(({ id }) => id);
      const { readable, completeness } = projectionReadState(db, [projection], ids, fault);
      if (!readable) return { ...EMPTY[kind](), pending: completeness, ended };
      const state = { behind: completeness.reason === "behind" && fault !== "no-fact-check" };
      const answer = act(new Prototype(renamed(db, seen), db, state));
      return { ...answer, ...(completeness.state === "complete" ? {} : { pending: completeness }), ended };
    });
  }
  return {
    recall: (options) => read("recall", options.projectId, (index) => index.recall(options)),
    rankKnowledge: (options) => read("rankKnowledge", options.projectId, (index) => index.rankKnowledge(options)),
    weighted: (weights, projectId, count) =>
      read("weighted", projectId, (index) => ({ items: index.knowledgeForWeightedPaths(new Map(weights), projectId, count) })),
  };
}
