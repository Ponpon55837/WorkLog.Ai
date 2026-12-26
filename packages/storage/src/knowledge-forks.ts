import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeForkMark } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import type { ChainRow } from "./knowledge-service.js";
import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";

/**
 * What the replacements of one Knowledge item p say about it, all of it computed from `supersedes_id` and the audit:
 *
 *   branches(p) = direct replacements c of p, with c or anything that replaced c active
 *   rules(p)    = the active items on those branches; a branch can hold several
 *   open(p)     ⟺ |branches(p)| ≥ 2 ∧ no one "keep them all" decision covers branches(p)
 *
 * p is on none of its own branches, so items that replace one another in a circle still have an answer.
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
}

/** The field of an audit snapshot that holds a "keep them all" decision: the branches it was about. */
export const KEPT_BRANCHES_FIELD = "keptSuccessorIds";
const KEPT_BRANCHES_CHANGE = JSON.stringify([KEPT_BRANCHES_FIELD]);
const NAMED_LIMIT = 3;

/** Active items under a node: a stretch of `active`, which goes round when the node is on a circle. */
interface Stretch {
  from: number;
  count: number;
}

interface Node {
  row: ChainRow;
  parent?: Node;
  /** By id, without the one on the node's own circle. */
  children: Node[];
  circle?: Circle;
  nextOnCircle?: Node;
  /** The node and its `children`'s subtrees. */
  under: Stretch;
}

interface Circle {
  nodes: Node[];
  under: Stretch;
  /** Its members with an open fork, and the active items under them that are not on the circle. */
  forks: Node[];
  aside: number;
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
    WHERE p.project_id = above.project_id AND (
      SELECT COUNT(*) FROM ${throughIndex("idx_knowledge_supersedes", "c")}
      WHERE c.supersedes_id = p.id AND c.project_id = p.project_id
    ) > 1`)}`;

const FAMILIES_OF_SQL = `WITH RECURSIVE ${FAMILY_SQL(`SELECT p.id, p.project_id, p.status, p.supersedes_id
    FROM ${byIdList("sqlite_autoindex_knowledge_1", "p")} ON p.id = ids.value`)}`;

const FAMILIES_IN_SQL = `SELECT k.id, k.project_id AS projectId, k.status, k.supersedes_id AS supersedesId
  FROM ${byIdList("idx_knowledge_project_status_updated_walk", "k")} ON k.project_id = ids.value`;

/** Every item of a tracked project that more than one item replaced: a walk of the index of replacements only. */
const REPLACED_TWICE_SQL = (scoped: boolean) => `SELECT p.id
  FROM (SELECT r.supersedes_id AS id FROM ${throughIndex("idx_knowledge_supersedes", "r")}
    WHERE r.supersedes_id IS NOT NULL GROUP BY r.supersedes_id HAVING COUNT(*) > 1) AS replaced
  CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "p")} ON p.id = replaced.id
  WHERE ${TRACKED_PROJECT_SQL("p")}${scoped ? " AND p.project_id = ?" : ""}`;

const REPLACED_SQL = `SELECT p.id, p.title, ${PROJECT_NAME_SQL("p")} AS project_name
  FROM ${byIdList("sqlite_autoindex_knowledge_1", "p")} ON p.id = ids.value`;
const RECORDED_AT_SQL = `SELECT k.id, k.created_at
  FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`;

const KEPT_SQL = `SELECT a.knowledge_id AS id, a.after_json -> '${KEPT_BRANCHES_FIELD}' AS kept
  FROM ${byIdList("idx_knowledge_audit_knowledge_occurred", "a")} ON a.knowledge_id = ids.value
  WHERE a.changed_fields_json = ?`;

/** The active items under a node of a circle that are not on the circle. */
function aside({ row, under }: Node): Stretch {
  const itself = row.status === "active" ? 1 : 0;
  return { from: under.from + itself, count: under.count - itself };
}

function keptBranches(json: string | null): string[] {
  const value: unknown = json === null ? undefined : JSON.parse(json);
  return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
}

function keptDecisions(db: DatabaseSync, ids: readonly string[]): Map<string, string[][]> {
  const decisions = new Map<string, string[][]>();
  if (ids.length === 0) return decisions;
  for (const { id, kept } of db.prepare(KEPT_SQL).all(idListJson(ids), KEPT_BRANCHES_CHANGE) as Array<{
    id: string;
    kept: string | null;
  }>) {
    const list = decisions.get(id);
    if (list) list.push(keptBranches(kept));
    else decisions.set(id, [keptBranches(kept)]);
  }
  return decisions;
}

/**
 * The replacement trees of `rows`, and what `KnowledgeFork` defines on them. One pass lists the active items so that
 * each subtree is a stretch of the list; every answer is then a sum over a node's own children. O(n log n) for n rows,
 * the sort of siblings by id, whatever the depth; no recursion.
 */
class KnowledgeFamilies {
  private readonly nodes = new Map<string, Node>();
  /** Each node after the one it replaced; the nodes of a circle in its order. */
  private readonly order: Node[] = [];
  private readonly active: string[] = [];
  private readonly opened = new Map<string, OpenFork>();

  /** `decisionsOf` is asked once, for the items with two branches or more, and not at all when there is none. */
  public constructor(
    rows: Iterable<ChainRow>,
    decisionsOf: (ids: string[]) => ReadonlyMap<string, readonly (readonly string[])[]>,
  ) {
    for (const row of rows) this.nodes.set(row.id, { row, children: [], under: { from: 0, count: 0 } });
    for (const node of this.nodes.values()) {
      const parent = node.row.supersedesId === null ? undefined : this.nodes.get(node.row.supersedesId);
      if (parent?.row.projectId === node.row.projectId) node.parent = parent;
    }
    const circles = this.findCircles();
    for (const node of this.nodes.values()) if (node.parent && !node.circle) node.parent.children.push(node);
    for (const node of this.nodes.values()) {
      node.children.sort((left, right) => compareSqlText(left.row.id, right.row.id));
    }
    for (const node of this.nodes.values()) if (!node.parent) this.place(node);
    for (const circle of circles) {
      const from = this.active.length;
      for (const node of circle.nodes) this.place(node);
      circle.under = { from, count: this.active.length - from };
    }
    const forked = this.order.flatMap((node) => {
      const branches = this.branchesOf(node);
      return branches.length > 1 ? [{ id: node.row.id, branches }] : [];
    });
    if (forked.length === 0) return;
    const decisions = decisionsOf(forked.map(({ id }) => id));
    for (const { id, branches } of forked) {
      const settled = (decisions.get(id) ?? []).some((kept) => {
        const covered = new Set(kept);
        return branches.every((branch) => covered.has(branch.id));
      });
      if (settled) continue;
      this.opened.set(id, { branches, total: branches.reduce((sum, { count }) => sum + count, 0) });
    }
    for (const circle of circles) {
      circle.forks = circle.nodes.filter((node) => this.opened.has(node.row.id));
      circle.aside = circle.forks.reduce((sum, node) => sum + aside(node).count, 0);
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
        ruleIds: this.names(node, branch, branch.count).sort(compareSqlText),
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
      const mark = node.circle ? this.toldOnCircle(node, node.circle) : this.toldByParent(node, told);
      told.set(node, mark);
      const { sourceId, ids, total } = mark;
      if (sourceId !== undefined && node.row.status === "active") marks.set(node.row.id, { sourceId, ids, total });
    }
    return marks;
  }

  private findCircles(): Circle[] {
    const circles: Circle[] = [];
    const checked = new Set<Node>();
    for (const start of this.nodes.values()) {
      const path = new Map<Node, number>();
      let node: Node | undefined = start;
      for (; node && !checked.has(node) && !path.has(node); node = node.parent) path.set(node, path.size);
      const met = node && path.get(node);
      for (const member of path.keys()) checked.add(member);
      if (met === undefined) continue;
      // Each member replaced the next of the path, so the path runs from the later one to the earlier.
      const nodes = [...path.keys()].slice(met).reverse();
      const first = nodes.reduce((at, member, index) => (member.row.id < nodes[at]!.row.id ? index : at), 0);
      const circle: Circle = {
        nodes: [...nodes.slice(first), ...nodes.slice(0, first)],
        under: { from: 0, count: 0 },
        forks: [],
        aside: 0,
      };
      for (const [index, member] of circle.nodes.entries()) {
        member.circle = circle;
        member.nextOnCircle = circle.nodes[(index + 1) % circle.nodes.length]!;
      }
      circles.push(circle);
    }
    return circles;
  }

  /** Lists `root` and its subtree: each node, then its children's subtrees in id order. */
  private place(root: Node): void {
    const open: Array<{ node: Node; next: number }> = [];
    const enter = (node: Node) => {
      node.under.from = this.active.length;
      if (node.row.status === "active") this.active.push(node.row.id);
      this.order.push(node);
      open.push({ node, next: 0 });
    };
    enter(root);
    while (open.length > 0) {
      const top = open.at(-1)!;
      const child = top.node.children[top.next];
      top.next += 1;
      if (child) enter(child);
      else {
        top.node.under.count = this.active.length - top.node.under.from;
        open.pop();
      }
    }
  }

  /** The branches with an active item, in id order. */
  private branchesOf(node: Node): Branch[] {
    const branches = node.children.map((child) => ({ id: child.row.id, ...child.under }));
    if (node.circle) {
      // Round the circle from the next node to this one again: everything on it but this node and its own subtrees.
      const { from, count } = node.under;
      branches.push({ id: node.nextOnCircle!.row.id, from: from + count, count: node.circle.under.count - count });
      branches.sort((left, right) => compareSqlText(left.id, right.id));
    }
    return branches.filter((branch) => branch.count > 0);
  }

  private names(node: Node, stretch: Stretch, limit: number): string[] {
    const { from: start, count: size } = node.circle?.under ?? { from: 0, count: this.active.length };
    return Array.from(
      { length: Math.min(stretch.count, limit) },
      (_, index) => this.active[start + ((stretch.from - start + index) % size)]!,
    );
  }

  private toldByParent(node: Node, told: ReadonlyMap<Node, Told>): Told {
    if (!node.parent) return { ids: [], total: 0 };
    const above = told.get(node.parent)!;
    const fork = this.opened.get(node.parent.row.id);
    if (!fork || node.under.count === 0) return above;
    const ids: string[] = [];
    let total = fork.total - node.under.count;
    for (const branch of fork.branches) {
      if (ids.length >= NAMED_LIMIT) break;
      if (branch.id !== node.row.id) ids.push(...this.names(node.parent, branch, NAMED_LIMIT - ids.length));
    }
    // An open fork on a circle already counts everything the circle's other forks could add.
    if (!node.parent.circle) {
      ids.push(...above.ids.slice(0, NAMED_LIMIT - ids.length));
      total += above.total;
    }
    return { sourceId: node.parent.row.id, ids, total };
  }

  /** What the other forks on the circle say of `node`: it reaches each of them round the circle. */
  private toldOnCircle(node: Node, circle: Circle): Told {
    const told: Told = { ids: [], total: circle.aside - (this.opened.has(node.row.id) ? aside(node).count : 0) };
    for (const source of circle.forks) {
      if (told.ids.length >= NAMED_LIMIT) break;
      if (source === node) continue;
      told.sourceId ??= source.row.id;
      told.ids.push(...this.names(source, aside(source), NAMED_LIMIT - told.ids.length));
    }
    return told;
  }
}

function readFamilies(db: DatabaseSync, sql: string, ids: readonly string[]): KnowledgeFamilies {
  const rows = db.prepare(sql).all(idListJson(ids)) as unknown as ChainRow[];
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

/** The undecided fork of one item, read by its key. */
export function openForkOf(db: DatabaseSync, projectId: string, id: string): UndecidedFork | undefined {
  const fork = forkOf(db, id);
  return fork?.open && fork.projectId === projectId ? describeForks(db, [fork])[0] : undefined;
}

/**
 * The forks an import opens or adds a rule to: { p : open(p) after ∧ rules(p) after ⊄ the rules of the open fork here },
 * which are the reminders it brings. `planned` are the Knowledge rows the import writes, `archived` the ids it archives
 * and `audit` the history rows it adds. Read before the write: one scan of the Knowledge of the projects written to, and
 * only when a written row replaces another.
 */
export function forksOpenedBy(
  db: DatabaseSync,
  planned: ReadonlyMap<string, ChainRow>,
  archived: readonly string[],
  audit: ReadonlyArray<Record<string, unknown>>,
): Set<string> {
  const projects = new Set<string>();
  for (const row of planned.values()) if (row.supersedesId !== null) projects.add(row.projectId);
  if (projects.size === 0) return new Set();
  const stored = db.prepare(FAMILIES_IN_SQL).all(idListJson([...projects])) as unknown as ChainRow[];
  const after = new Map(stored.map((row) => [row.id, row]));
  for (const row of planned.values()) if (projects.has(row.projectId)) after.set(row.id, row);
  for (const id of archived) {
    const row = after.get(id);
    if (row) after.set(id, { ...row, status: "archived" });
  }
  const forks = new KnowledgeFamilies(after.values(), (ids) => {
    const decisions = keptDecisions(db, ids);
    for (const row of audit) {
      if (row.changed_fields_json !== KEPT_BRANCHES_CHANGE) continue;
      const after = JSON.parse(String(row.after_json)) as Record<string, unknown> | null;
      const id = String(row.knowledge_id);
      const kept = keptBranches(JSON.stringify(after?.[KEPT_BRANCHES_FIELD] ?? null));
      decisions.set(id, [...(decisions.get(id) ?? []), kept]);
    }
    return decisions;
  }).openForks();
  if (forks.length === 0) return new Set();
  const before = new KnowledgeFamilies(stored, (ids) => keptDecisions(db, ids));
  return new Set(
    forks.flatMap((fork) => {
      const known = before.fork(fork.id);
      const seen = new Set(known?.open ? rulesOf(known) : []);
      return rulesOf(fork).every((id) => seen.has(id)) ? [] : [fork.id];
    }),
  );
}

function describeForks(db: DatabaseSync, forks: readonly KnowledgeFork[]): UndecidedFork[] {
  if (forks.length === 0) return [];
  const read = <Row extends { id: string }>(sql: string, ids: readonly string[]) =>
    new Map((db.prepare(sql).all(idListJson(ids)) as unknown as Row[]).map((row) => [row.id, row]));
  const replaced = read<{ id: string; title: string; project_name: string }>(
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
    ruleIds,
    newestRuleAt: ruleIds.reduce((newest, id) => {
      const at = recorded.get(id)!.created_at;
      return at > newest ? at : newest;
    }, ""),
  }));
}
