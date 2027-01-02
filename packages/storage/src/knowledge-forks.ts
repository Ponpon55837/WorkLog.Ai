import type { DatabaseSync } from "node:sqlite";
import { decode, type KnowledgeForkMark, type ProjectDataRow } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import type { ChainRow } from "./knowledge-service.js";
import { ownStatus, type StoredStatus } from "./knowledge-own-status.js";
import { prepared } from "./prepared-statements.js";
import { hydrateRow } from "./project-data-spill.js";
import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

/**
 * What the replacements of one Knowledge item p say about it, all of it computed from `supersedes_id` and the audit:
 *
 *   branches(p) = direct replacements c of p, with c or anything that replaced c active
 *   rules(p)    = the active items on those branches; a branch can hold several
 *   covers(K,p) ⟺ ∀ b ∈ branches(p): tree(b) ∩ K ≠ ∅        tree(x) = x and everything that replaced it
 *   open(p)     ⟺ |branches(p)| ≥ 2 ∧ no "keep them all" decision K on p or above it covers(K,p)
 *
 * K is what the user was shown: the branches and rules(p) of that moment.
 *
 * A replacement counts when both items are of one project and not on one circle: nothing says which of a circle came
 * first, and without those links the replacements are trees.
 */
export interface KnowledgeFork {
  id: string;
  projectId: string;
  branches: Array<{ id: string; ruleIds: string[] }>;
  open: boolean;
}

export interface UndecidedFork {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  /** In id order. */
  ruleIds: string[];
  newestRuleAt: string;
  /** Of the item that was replaced. */
  walkSeq: number;
}

/** The field of an audit snapshot that holds a "keep them all" decision: the branches and rules it was about. */
export const KEPT_BRANCHES_FIELD = "keptSuccessorIds";
const KEPT_BRANCHES_CHANGE = JSON.stringify([KEPT_BRANCHES_FIELD]);
const NAMED_LIMIT = 3;

/** Active items under a node: a stretch of `active`. */
interface Stretch {
  from: number;
  count: number;
}

interface Linked<T> {
  row: ChainRow;
  parent?: T;
  /** By id. */
  children: T[];
}

/** The decisions on a node and above it, shared along each path; each as the sorted places of the ids it names. */
interface Decided {
  places: number[];
  above?: Decided;
}

interface Node extends Linked<Node> {
  /** The node and its subtree. */
  under: Stretch;
  /** Its place in the order, where the `size` places from it are its subtree. */
  place: number;
  size: number;
  decided?: Decided;
}

interface OpenFork {
  branches: Branch[];
  total: number;
}

type Branch = Stretch & { id: string };
type Told = Partial<Pick<KnowledgeForkMark, "sourceId">> & Omit<KnowledgeForkMark, "sourceId">;

/** Both statements walk `UNION` over one row per item, so a circle ends. */
const FAMILY_SQL = (roots: string) => `family(id, project_id, status, supersedes_id) AS (
    ${roots}
    UNION
    SELECT k.id, k.project_id, k.status, k.supersedes_id
    FROM family CROSS JOIN ${throughIndex("idx_knowledge_supersedes", "k")} ON k.supersedes_id = family.id
    WHERE k.project_id = family.project_id
  )
  SELECT id, project_id AS projectId, status, supersedes_id AS supersedesId FROM family`;

/**
 * Only such an item can hold a decision: Knowledge is never deleted but with its project, so a fork stays one here.
 */
const REPLACED_MORE_THAN_ONCE = `(
      SELECT COUNT(*) FROM ${throughIndex("idx_knowledge_supersedes", "c")}
      WHERE c.supersedes_id = p.id AND c.project_id = p.project_id
    ) > 1`;

/** The ancestors of the listed active items that more than one item replaced, with everything that replaced them. */
const FAMILIES_ABOVE_SQL = `WITH RECURSIVE above(id, project_id) AS (
    SELECT k.supersedes_id, k.project_id FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
    WHERE k.status = 'active' AND k.supersedes_id IS NOT NULL
    UNION
    SELECT k.supersedes_id, k.project_id
    FROM above CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = above.id
    WHERE k.project_id = above.project_id AND k.supersedes_id IS NOT NULL
  ), ${FAMILY_SQL(`SELECT p.id, p.project_id, p.status, p.supersedes_id
    FROM above CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "p")} ON p.id = above.id
    WHERE p.project_id = above.project_id AND ${REPLACED_MORE_THAN_ONCE}`)}`;

/** The listed items with everything that replaced them, and the same for those above them a decision can be on. */
const FAMILIES_OF_SQL = `WITH RECURSIVE above(id, project_id) AS (
    SELECT p.id, p.project_id FROM ${byIdList("sqlite_autoindex_knowledge_1", "p")} ON p.id = ids.value
    UNION
    SELECT k.supersedes_id, k.project_id
    FROM above CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = above.id
    WHERE k.project_id = above.project_id AND k.supersedes_id IS NOT NULL
  ), ${FAMILY_SQL(`SELECT p.id, p.project_id, p.status, p.supersedes_id
    FROM above CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "p")} ON p.id = above.id
    WHERE p.project_id = above.project_id AND (p.id IN (SELECT value FROM json_each(?)) OR ${REPLACED_MORE_THAN_ONCE})`)}`;

const FAMILIES_IN_SQL = `SELECT k.id, k.project_id AS projectId, k.status, k.supersedes_id AS supersedesId,
    k.status_overridden AS overridden
  FROM ${byIdList("idx_knowledge_project_status_updated_walk", "k")} ON k.project_id = ids.value`;

/** Every item of a tracked project that more than one item replaced: a walk of the index of replacements only. */
const REPLACED_TWICE_SQL = (scoped: boolean) => `SELECT p.id
  FROM (SELECT r.supersedes_id AS id FROM ${throughIndex("idx_knowledge_supersedes", "r")}
    WHERE r.supersedes_id IS NOT NULL GROUP BY r.supersedes_id HAVING COUNT(*) > 1) AS replaced
  CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "p")} ON p.id = replaced.id
  WHERE ${TRACKED_PROJECT_SQL("p")}${scoped ? " AND p.project_id = ?" : ""}`;

const REPLACED_SQL = `SELECT p.id, p.title, p.walk_seq, ${PROJECT_NAME_SQL("p")} AS project_name
  FROM ${byIdList("sqlite_autoindex_knowledge_1", "p")} ON p.id = ids.value`;
const RECORDED_AT_SQL = `SELECT k.id, k.created_at
  FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`;

/** A row whose changed fields nobody can read is a decision where its snapshot says so. */
const KEPT_SQL = `SELECT a.id AS auditId, a.knowledge_id AS id,
    ${storedCaseSql("a.after_json", CELLS.knowledge_audit.after_json, {
      value: `a.after_json -> '${KEPT_BRANCHES_FIELD}'`,
      absent: "NULL",
      unreadable: "NULL",
    })} AS kept
  FROM ${byIdList("idx_knowledge_audit_knowledge_occurred", "a")} ON a.knowledge_id = ids.value
  WHERE a.changed_fields_json = ? OR (kept IS NOT NULL AND ${storedCaseSql(
    "a.changed_fields_json",
    CELLS.knowledge_audit.changed_fields_json,
    { value: "0", absent: "0", unreadable: "1" },
  )})`;

/**
 * The items of `ids` on a circle of `previous`, the one item each replaced: what an item on a circle replaced is on the
 * same circle, so these are the links that say nothing. O(n), each item walked once.
 */
export function onCircle(ids: Iterable<string>, previous: (id: string) => string | undefined): Set<string> {
  const circles = new Set<string>();
  const checked = new Set<string>();
  for (const start of ids) {
    const path = new Map<string, number>();
    let id: string | undefined = start;
    for (; id !== undefined && !checked.has(id) && !path.has(id); id = previous(id)) path.set(id, path.size);
    const met = id === undefined ? undefined : path.get(id);
    for (const [member, position] of path) {
      checked.add(member);
      if (met !== undefined && position >= met) circles.add(member);
    }
  }
  return circles;
}

/**
 * The items still active in a database or a file from before 1.8 though an active one of their project, not on a
 * circle, replaces them, directly or through earlier versions. The upgrade archives them, each `rankSuccessor` its own
 * row; an import reads a file of that time alike.
 */
export function leftActive(rows: Iterable<ProjectDataRow>): ProjectDataRow[] {
  const byId = new Map([...rows].map((row) => [String(row.id), row]));
  const previous = (id: string) => {
    const row = byId.get(id)!;
    const earlier = byId.get(String(row.supersedes_id));
    return earlier && earlier.project_id === row.project_id ? String(earlier.id) : undefined;
  };
  const isActive = (id: string) => byId.get(id)!.status === "active";
  const circular = onCircle(byId.keys(), previous);
  const behind = new Set<string>();
  for (const head of byId.keys()) {
    if (!isActive(head) || circular.has(head)) continue;
    for (let id = previous(head); id !== undefined && !behind.has(id); id = previous(id)) behind.add(id);
  }
  return [...behind].filter(isActive).map((id) => byId.get(id)!);
}

function keptBranches(json: string | null): string[] | undefined {
  const value: unknown = json === null ? undefined : JSON.parse(json);
  return Array.isArray(value) ? value.filter((id) => typeof id === "string") : undefined;
}

interface Decision {
  auditId: string;
  /** The item it is about. */
  about: string;
  /** Undefined where nobody can read which: it then settles no fork, and an import asks before any branch goes. */
  kept: string[] | undefined;
}

function keptDecisions(db: DatabaseSync, ids: readonly string[]): Map<string, Decision[]> {
  const decisions = new Map<string, Decision[]>();
  if (ids.length === 0) return decisions;
  for (const { auditId, id, kept } of db.prepare(KEPT_SQL).all(idListJson(ids), KEPT_BRANCHES_CHANGE) as Array<{
    auditId: string;
    id: string;
    kept: string | null;
  }>) {
    const decision = { auditId, about: id, kept: keptBranches(kept) };
    const list = decisions.get(id);
    if (list) list.push(decision);
    else decisions.set(id, [decision]);
  }
  return decisions;
}

/**
 * The replacement trees of `rows`, and their nodes in preorder, siblings by id: each node after the one it replaced and
 * each subtree a stretch. O(n log n) for n rows, the sort, whatever the depth; no recursion.
 */
function replacementTrees<T extends Linked<T>>(
  rows: Iterable<ChainRow>,
  node: (row: ChainRow) => T,
): { nodes: Map<string, T>; order: T[] } {
  const nodes = new Map<string, T>();
  for (const row of rows) nodes.set(row.id, node(row));
  const previous = (id: string) => {
    const { projectId, supersedesId } = nodes.get(id)!.row;
    const replaced = supersedesId === null ? undefined : nodes.get(supersedesId);
    return replaced?.row.projectId === projectId ? supersedesId! : undefined;
  };
  const circular = onCircle(nodes.keys(), previous);
  for (const [id, child] of nodes) {
    const replaced = circular.has(id) ? undefined : previous(id);
    if (replaced === undefined) continue;
    child.parent = nodes.get(replaced)!;
    child.parent.children.push(child);
  }
  const waiting: T[] = [];
  for (const each of nodes.values()) {
    each.children.sort((left, right) => compareSqlText(left.row.id, right.row.id));
    if (!each.parent) waiting.push(each);
  }
  waiting.reverse();
  const order: T[] = [];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    order.push(next);
    for (let at = next.children.length - 1; at >= 0; at -= 1) waiting.push(next.children[at]!);
  }
  return { nodes, order };
}

/** Whether one of the ascending `places` falls within the `size` places from `from`. */
function anyWithin(places: readonly number[], from: number, size: number): boolean {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (places[middle]! < from) low = middle + 1;
    else high = middle;
  }
  return low < places.length && places[low]! < from + size;
}

/**
 * What `KnowledgeFork` defines on the replacement trees of `rows`. The preorder lists the active items so that each
 * subtree is a stretch of the list; every answer is then a sum over a node's own children. A decision is checked by a
 * binary search for each branch among the places it names.
 */
class KnowledgeFamilies {
  private readonly nodes: Map<string, Node>;
  /** Each node after the one it replaced. */
  private readonly order: Node[];
  private readonly active: string[] = [];
  private readonly opened = new Map<string, OpenFork>();

  /** `decisionsOf` is asked once, for the items replaced more than once, and not at all without a fork. */
  public constructor(
    rows: Iterable<ChainRow>,
    decisionsOf: (ids: string[]) => ReadonlyMap<string, readonly Decision[]>,
  ) {
    const trees = replacementTrees<Node>(rows, (row) => ({
      row,
      children: [],
      under: { from: 0, count: 0 },
      place: 0,
      size: 1,
    }));
    this.nodes = trees.nodes;
    this.order = trees.order;
    for (const [place, node] of this.order.entries()) {
      node.place = place;
      node.under.from = this.active.length;
      if (node.row.status !== "active") continue;
      this.active.push(node.row.id);
      node.under.count = 1;
    }
    for (let at = this.order.length - 1; at >= 0; at -= 1) {
      const { parent, under, size } = this.order[at]!;
      if (!parent) continue;
      parent.under.count += under.count;
      parent.size += size;
    }
    const forked = this.order.flatMap((node) => {
      const branches = this.branchesOf(node);
      return branches.length > 1 ? [{ node, branches }] : [];
    });
    if (forked.length === 0) return;
    this.decide(decisionsOf(this.order.filter((node) => node.children.length > 1).map((node) => node.row.id)));
    for (const { node, branches } of forked) {
      let decided = node.decided;
      while (decided && !this.covers(decided.places, branches)) decided = decided.above;
      if (decided) continue;
      this.opened.set(node.row.id, { branches, total: branches.reduce((sum, { count }) => sum + count, 0) });
    }
  }

  public openForks(): KnowledgeFork[] {
    return [...this.opened.keys()].map((id) => this.fork(id)!);
  }

  public fork(id: string): KnowledgeFork | undefined {
    const node = this.nodes.get(id);
    if (!node) return undefined;
    return {
      id,
      projectId: node.row.projectId,
      branches: this.branchesOf(node).map((branch) => ({
        id: branch.id,
        ruleIds: this.names(branch, branch.count).sort(compareSqlText),
      })),
      open: this.opened.has(id),
    };
  }

  /** For each active item on a branch of an open fork, the active items on the other branches, the nearest fork first. */
  public marks(): Map<string, KnowledgeForkMark> {
    const told = new Map<Node, Told>();
    const marks = new Map<string, KnowledgeForkMark>();
    if (this.opened.size === 0) return marks;
    for (const node of this.order) {
      const mark = this.toldOf(node, told);
      told.set(node, mark);
      const { sourceId, ids, total } = mark;
      if (sourceId !== undefined && node.row.status === "active") marks.set(node.row.id, { sourceId, ids, total });
    }
    return marks;
  }

  private decide(decisions: ReadonlyMap<string, readonly Decision[]>): void {
    for (const node of this.order) {
      node.decided = node.parent?.decided;
      for (const { kept } of decisions.get(node.row.id) ?? []) {
        if (!kept) continue;
        const places = kept.flatMap((id) => this.nodes.get(id)?.place ?? []).sort((left, right) => left - right);
        node.decided = { places, ...(node.decided ? { above: node.decided } : {}) };
      }
    }
  }

  private covers(places: readonly number[], branches: readonly Branch[]): boolean {
    return branches.every(({ id }) => {
      const { place, size } = this.nodes.get(id)!;
      return anyWithin(places, place, size);
    });
  }

  /** The branches with an active item, in id order. */
  private branchesOf(node: Node): Branch[] {
    return node.children.map((child) => ({ id: child.row.id, ...child.under })).filter((branch) => branch.count > 0);
  }

  private names({ from, count }: Stretch, limit: number): string[] {
    return this.active.slice(from, from + Math.min(count, limit));
  }

  private toldOf(node: Node, told: ReadonlyMap<Node, Told>): Told {
    if (!node.parent) return { ids: [], total: 0 };
    const above = told.get(node.parent)!;
    const fork = this.opened.get(node.parent.row.id);
    if (!fork || node.under.count === 0) return above;
    const ids: string[] = [];
    for (const branch of fork.branches) {
      if (ids.length >= NAMED_LIMIT) break;
      if (branch.id !== node.row.id) ids.push(...this.names(branch, NAMED_LIMIT - ids.length));
    }
    ids.push(...above.ids.slice(0, NAMED_LIMIT - ids.length));
    return { sourceId: node.parent.row.id, ids, total: fork.total - node.under.count + above.total };
  }
}

function readFamilies(db: DatabaseSync, sql: string, ids: readonly string[]): KnowledgeFamilies {
  const list = idListJson(ids);
  const rows = prepared(db, sql).all(...(sql === FAMILIES_OF_SQL ? [list, list] : [list])) as unknown as ChainRow[];
  return new KnowledgeFamilies(rows, (forked) => keptDecisions(db, forked));
}

/**
 * The mark of each listed item that is active on a branch of an open fork; an item without one is in no undecided
 * fork. One statement for the whole list, over the items' ancestors and the families of those replaced more than once,
 * and one for the decisions when such a family has two active branches: nothing depends on how much Knowledge there is.
 */
export function forkMarks(db: DatabaseSync, ids: readonly string[]): Map<string, KnowledgeForkMark> {
  return ids.length === 0 ? new Map() : readFamilies(db, FAMILIES_ABOVE_SQL, ids).marks();
}

/** `forkMarks` for rows that already say which of them can be on a branch at all. */
export function forkMarksOf(
  db: DatabaseSync,
  items: ReadonlyArray<{ id: string; status: string; supersedesId?: string | null }>,
): Map<string, KnowledgeForkMark> {
  return forkMarks(
    db,
    items.flatMap((item) => (item.status === "active" && item.supersedesId ? [item.id] : [])),
  );
}

/** rules(p), in id order. */
export function rulesOf(fork: KnowledgeFork): string[] {
  return fork.branches.flatMap(({ ruleIds }) => ruleIds).sort(compareSqlText);
}

/** The branches of one item, decided or not. */
export function forkOf(db: DatabaseSync, id: string): KnowledgeFork | undefined {
  return readFamilies(db, FAMILIES_OF_SQL, [id]).fork(id);
}

/** The undecided forks of the tracked projects, or of one, each by the item its replacements replaced. */
export function openForks(db: DatabaseSync, projectId?: string): UndecidedFork[] {
  const replaced = db
    .prepare(REPLACED_TWICE_SQL(projectId !== undefined))
    .all(...(projectId === undefined ? [] : [projectId])) as Array<{ id: string }>;
  if (replaced.length === 0) return [];
  const families = readFamilies(
    db,
    FAMILIES_OF_SQL,
    replaced.map(({ id }) => id),
  );
  return describeForks(db, families.openForks());
}

/** What an import brings to the replacements: its plan, and what the file says. */
export interface ImportedKnowledge {
  /** The Knowledge rows the import writes. */
  planned: ReadonlyMap<string, ChainRow>;
  /** The ids its tail shows as archived, and as active again. */
  archived: readonly string[];
  released: readonly string[];
  /** The file's Knowledge rows the import could write, written or not. */
  file: readonly ChainRow[];
  /** The status of the stored row of an id of the file. */
  storedStatus: (id: string) => string | undefined;
  /** The file's history rows, and the ids among them that the import adds. */
  history: readonly ProjectDataRow[];
  added: ReadonlySet<string>;
}

interface ImportForks {
  /** The items of the groups the two computers decided opposite things about: the import writes nothing of them. */
  held: Set<string>;
  /** `{ p : open(p) after ∧ rules(p) after ⊄ the rules of the open fork here }`: the reminders the import brings. */
  opened: Set<string>;
}

/** A history row of a file, when it is a "keep them all" decision. */
function fileDecision(row: ProjectDataRow): Decision | undefined {
  const full = hydrateRow(row);
  const { after_json: after, changed_fields_json: changed } = CELLS.knowledge_audit;
  const snapshot = decode(after, String(full.after_json));
  const kept = snapshot.kind === "value" ? snapshot.value[KEPT_BRANCHES_FIELD] : undefined;
  const isDecision =
    full.changed_fields_json === KEPT_BRANCHES_CHANGE ||
    (kept !== undefined && decode(changed, String(full.changed_fields_json)).kind === "unreadable");
  if (!isDecision) return undefined;
  return {
    auditId: String(full.id),
    about: String(full.knowledge_id),
    kept: keptBranches(JSON.stringify(kept ?? null)),
  };
}

type StoredChain = ChainRow & StoredStatus;

interface Side {
  tree: boolean;
  below: boolean;
}

/** An item with whether it or a replacement of it is active here (L), in the file (F) and after the import (M). */
interface Judged extends Linked<Judged> {
  here: Side;
  there: Side;
  merged: Side;
  root?: Judged;
}

/** The rows of the projects concerned here (L), in the file (F) and after the row rules (M), each with its own status. */
interface Sides {
  here: ReadonlyMap<string, ChainRow>;
  there: ReadonlyMap<string, ChainRow>;
  merged: ReadonlyMap<string, ChainRow>;
}

/** The trees of the three sides joined, each item knowing on which side it or a replacement of it is active. O(n). */
function judgedTrees(sides: Sides) {
  const union = new Map([...sides.there, ...sides.here, ...sides.merged]);
  const side = (): Side => ({ tree: false, below: false });
  const trees = replacementTrees<Judged>(union.values(), (row) => ({
    row,
    children: [],
    here: side(),
    there: side(),
    merged: side(),
  }));
  for (const node of trees.order) node.root = node.parent?.root ?? node;
  for (let at = trees.order.length - 1; at >= 0; at -= 1) {
    const node = trees.order[at]!;
    for (const name of ["here", "there", "merged"] as const) {
      node[name].tree = node[name].below || sides[name].get(node.row.id)?.status === "active";
      if (node.parent && node[name].tree) node.parent[name].below = true;
    }
  }
  return trees;
}

/**
 * The groups, items joined by replacements, where what one computer keeps is gone after the import and the other did not
 * reject it knowingly. With L, F and M the rows here, in the file and after the row rules, K a "keep them all" decision
 * only side s has, and alive_s(U) "an item of U is active in s":
 *
 *   overruled(K,u) ⟺ u ∈ K ∧ alive_s(tree(u)) ∧ ¬alive_M(tree(u))
 *   emptied(u)     ⟺ alive_L(below(u)) ∧ alive_F(below(u)) ∧ ¬alive_M(below(u))        below(u) = tree(u) ∖ {u}
 *   held(g)        ⟺ some overruled or emptied in g
 *
 * Only a group with an item that L or F keeps and M does not can hold, so decisions are read for those alone. O(n log n)
 * for the n rows of the projects; no time is compared.
 */
function opposedGroups(
  db: DatabaseSync,
  history: readonly ProjectDataRow[],
  sides: Sides,
  dying: readonly string[],
): Set<string> {
  const { nodes, order } = judgedTrees(sides);
  const doubtful = new Set(dying.map((id) => nodes.get(id)!.root));
  const forked = new Set(
    order.filter((node) => node.children.length > 1 && doubtful.has(node.root)).map((node) => node.row.id),
  );
  const local = [...keptDecisions(db, [...forked]).values()].flat();
  const carried = history.flatMap((row) => (forked.has(String(row.knowledge_id)) ? (fileDecision(row) ?? []) : []));
  const opposed = new Set<Judged>();
  for (const [decisions, others, name] of [
    [local, carried, "here"],
    [carried, local, "there"],
  ] as const) {
    const shared = new Set(others.map(({ auditId }) => auditId));
    for (const { auditId, about, kept } of decisions) {
      if (shared.has(auditId)) continue;
      for (const id of kept ?? nodes.get(about)?.children.map(({ row }) => row.id) ?? []) {
        const node = nodes.get(id);
        if (node && node[name].tree && !node.merged.tree) opposed.add(node.root!);
      }
    }
  }
  for (const node of order) {
    if (node.here.below && node.there.below && !node.merged.below) opposed.add(node.root!);
  }
  return new Set(order.filter((node) => opposed.has(node.root!)).map((node) => node.row.id));
}

/** The projects where a written row replaces another, or a replacement active in the file is not active after the plan. */
function projectsConcerned({ planned, file, storedStatus }: ImportedKnowledge): Set<string> {
  const projects = new Set<string>();
  for (const row of planned.values()) if (row.supersedesId !== null) projects.add(row.projectId);
  for (const row of file) {
    if (row.supersedesId === null || row.status !== "active") continue;
    if ((planned.get(row.id)?.status ?? storedStatus(row.id)) !== "active") projects.add(row.projectId);
  }
  return projects;
}

/** The rows of the projects with the planned ones in their place. */
function withPlanned(
  stored: readonly ChainRow[],
  { planned }: ImportedKnowledge,
  projects: ReadonlySet<string>,
): Map<string, ChainRow> {
  const after = new Map(stored.map((row) => [row.id, row]));
  for (const row of planned.values()) if (projects.has(row.projectId)) after.set(row.id, row);
  return after;
}

/** The rows of the projects as the plan leaves them shown. */
function rowsAfter(
  stored: readonly ChainRow[],
  imported: ImportedKnowledge,
  projects: ReadonlySet<string>,
): Map<string, ChainRow> {
  const { archived, released } = imported;
  const after = withPlanned(stored, imported, projects);
  for (const [ids, status] of [
    [archived, "archived"],
    [released, "active"],
  ] as const) {
    for (const id of ids) {
      const row = after.get(id);
      if (row) after.set(id, { ...row, status });
    }
  }
  return after;
}

/**
 * The items an import leaves alone (`opposedGroups`). All three sides are read by the own status of each item: that a
 * newer version hides one is nobody's decision, and says nothing against the other computer's.
 */
function opposedTo(
  db: DatabaseSync,
  imported: ImportedKnowledge,
  stored: readonly StoredChain[],
  projects: ReadonlySet<string>,
): Set<string> {
  const owned = stored.map((row) => ({ ...row, status: ownStatus(row) }));
  const offered = imported.file.filter((row) => projects.has(row.projectId));
  const merged = withPlanned(owned, imported, projects);
  // A unit that dies has an item that was active on a side, and only replacements are units.
  const dying = [...owned, ...offered].flatMap((row) =>
    row.supersedesId !== null && row.status === "active" && merged.get(row.id)?.status !== "active" ? [row.id] : [],
  );
  if (dying.length === 0) return new Set();
  const byId = (rows: readonly ChainRow[]) => new Map(rows.map((row) => [row.id, row]));
  return opposedGroups(db, imported.history, { here: byId(owned), there: byId(offered), merged }, dying);
}

/**
 * What an import does to the forks, read before the write: one scan of the Knowledge of the projects concerned, and only
 * when a written row replaces another or a replacement active in the file is not active after the plan. `judge` is off
 * for a plan that already leaves the held groups out.
 */
export function importForks(db: DatabaseSync, imported: ImportedKnowledge, judge: boolean): ImportForks {
  const none = { held: new Set<string>(), opened: new Set<string>() };
  const projects = projectsConcerned(imported);
  if (projects.size === 0) return none;
  const stored = db.prepare(FAMILIES_IN_SQL).all(idListJson([...projects])) as unknown as StoredChain[];
  if (judge) {
    const held = opposedTo(db, imported, stored, projects);
    if (held.size > 0) return { ...none, held };
  }

  const after = rowsAfter(stored, imported, projects);
  const forks = new KnowledgeFamilies(after.values(), (ids) => {
    const decisions = keptDecisions(db, ids);
    const listed = new Set(ids);
    for (const row of imported.history) {
      const id = String(row.knowledge_id);
      if (!listed.has(id) || !imported.added.has(String(row.id))) continue;
      const decision = fileDecision(row);
      if (decision) decisions.set(id, [...(decisions.get(id) ?? []), decision]);
    }
    return decisions;
  }).openForks();
  if (forks.length === 0) return none;
  const before = new KnowledgeFamilies(stored, (ids) => keptDecisions(db, ids));
  return {
    ...none,
    opened: new Set(
      forks.flatMap((fork) => {
        const known = before.fork(fork.id);
        const seen = new Set(known?.open ? rulesOf(known) : []);
        return rulesOf(fork).every((id) => seen.has(id)) ? [] : [fork.id];
      }),
    ),
  };
}

function describeForks(db: DatabaseSync, forks: readonly KnowledgeFork[]): UndecidedFork[] {
  if (forks.length === 0) return [];
  const read = <Row extends { id: string }>(sql: string, ids: readonly string[]) =>
    new Map((prepared(db, sql).all(idListJson(ids)) as unknown as Row[]).map((row) => [row.id, row]));
  const replaced = read<{ id: string; title: string; walk_seq: number; project_name: string }>(
    REPLACED_SQL,
    forks.map(({ id }) => id),
  );
  const rules = forks.map((fork) => ({ fork, ruleIds: rulesOf(fork) }));
  const recorded = read<{ id: string; created_at: string }>(RECORDED_AT_SQL, [
    ...new Set(rules.flatMap(({ ruleIds }) => ruleIds)),
  ]);
  return rules.map(({ fork, ruleIds }) => ({
    id: fork.id,
    projectId: fork.projectId,
    projectName: replaced.get(fork.id)!.project_name,
    title: replaced.get(fork.id)!.title,
    walkSeq: replaced.get(fork.id)!.walk_seq,
    ruleIds,
    newestRuleAt: ruleIds.reduce((newest, id) => {
      const at = recorded.get(id)!.created_at;
      return at > newest ? at : newest;
    }, ""),
  }));
}
