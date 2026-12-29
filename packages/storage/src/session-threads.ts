import type { DatabaseSync } from "node:sqlite";
import type {
  Page,
  ThreadFold,
  ThreadListResult,
  ThreadMember,
  ThreadOwedPageResult,
  ThreadOwedThing,
  ThreadResult,
  ThreadRow,
  ThreadSegmentPageResult,
  ThreadSummary,
  ThreadWorkspace,
} from "@work-intelligence/core";
import type { CursorValue } from "./query/cursor-codec.js";
import { runKeysetRows, type KeysetFilter } from "./query/keyset.js";
import {
  THREAD_OWED_BY_MEMBER,
  THREAD_SEGMENT_BY_COMPLETED,
  THREADS_BY_LATEST,
  type ThreadKeyRow,
} from "./query/keyset-specs.js";
import { continuationReader, readContinuations, type LinkCandidate } from "./query/link-candidates.js";
import {
  readThreadMemberFacts,
  readThreadSessions,
  type ThreadMemberFacts,
  type ThreadSessionRow,
} from "./query/thread-reads.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** A thread of at most 2k-1 members is shown whole; a longer one shows k-2 besides its first and latest. */
const THREAD_SHOWN_K = 12;

interface Node {
  id: string;
  walkSeq: number;
  title: string;
  completedAt: string;
  voided: boolean;
  projectId: string;
  projectName: string;
}

/** The live `continues` links a Session made (`parents`) and received (`children`), as the tracked Sessions at the other end. */
interface Continuations {
  /** In `walk_seq` order: the first is followed. */
  parents(id: string): readonly Node[];
  children(id: string): readonly Node[];
}

interface Explored {
  members: Map<string, Node>;
  /** Visible Sessions that continue a member, by member. */
  continuedBy: Map<string, number>;
}

/** A thread as every read of it starts: its links, its members and the visible ones, oldest completion first. */
interface OpenThread {
  links: Continuations;
  explored: Explored;
  visible: Node[];
}

function newer(left: Node, right: Node): boolean {
  return left.completedAt === right.completedAt ? left.walkSeq > right.walkSeq : left.completedAt > right.completedAt;
}

function byTime(left: Node, right: Node): number {
  return newer(left, right) ? 1 : -1;
}

function nodeOfRow(row: ThreadSessionRow): Node {
  return {
    id: row.id,
    walkSeq: row.walk_seq,
    title: row.title,
    completedAt: row.completed_at,
    voided: row.voided_at !== null,
    projectId: row.project_id,
    projectName: row.project_name,
  };
}

function nodeOfLink(row: LinkCandidate): Node | undefined {
  if (row.project_status !== "tracked" || row.other_id === null) return undefined;
  return {
    id: row.other_id,
    walkSeq: row.other_walk_seq!,
    title: row.title!,
    completedAt: row.completed_at!,
    voided: row.voided_at !== null,
    projectId: row.project_id!,
    projectName: row.project_name!,
  };
}

/** The links of the Sessions asked for, each read once. */
function linksAsAsked(db: DatabaseSync): Continuations {
  const read = continuationReader(db);
  const reader = (side: "parents" | "children") => {
    const known = new Map<string, Node[]>();
    return (id: string): Node[] => {
      const nodes = known.get(id) ?? read(side, id).flatMap((row) => nodeOfLink(row) ?? []);
      known.set(id, nodes);
      return nodes;
    };
  };
  return { parents: reader("parents"), children: reader("children") };
}

/** Every link of the history, read in two statements, and the Sessions at their ends. */
function everyLink(db: DatabaseSync): { links: Continuations; nodes: Iterable<Node> } {
  const continuations = readContinuations(db);
  const nodes = new Map<string, Node>();
  for (const row of readThreadSessions(
    db,
    continuations.flatMap((link) => [link.session_id, link.related_session_id]),
  ))
    if (row.project_status === "tracked") nodes.set(row.id, nodeOfRow(row));
  const parents = new Map<string, Node[]>();
  const children = new Map<string, Node[]>();
  const add = (side: Map<string, Node[]>, id: string, node: Node) => {
    const known = side.get(id);
    if (known) known.push(node);
    else side.set(id, [node]);
  };
  for (const link of continuations) {
    const child = nodes.get(link.session_id);
    const parent = nodes.get(link.related_session_id);
    if (!child || !parent) continue;
    add(parents, child.id, parent);
    add(children, parent.id, child);
  }
  return {
    links: { parents: (id) => parents.get(id) ?? [], children: (id) => children.get(id) ?? [] },
    nodes: nodes.values(),
  };
}

/**
 * Where the walk of `node`'s thread begins: follow upstream until there is none, or a Session repeats. Any Session of a
 * cycle reaches all of it going down, so where the walk stops in one does not matter.
 */
function startOf(links: Continuations, node: Node): Node {
  const passed = new Set([node.id]);
  for (let current = node; ;) {
    const followed = links.parents(current.id)[0];
    if (!followed || passed.has(followed.id)) return current;
    passed.add(followed.id);
    current = followed;
  }
}

/** The members of the thread of `node`: the Sessions that reach its start by following upstream. */
function explore(links: Continuations, node: Node): Explored {
  const start = startOf(links, node);
  const members = new Map([[start.id, start]]);
  const continuedBy = new Map<string, number>();
  // A Map iterates over what is added to it on the way: the queue of a breadth-first walk.
  for (const id of members.keys()) {
    const children = links.children(id);
    continuedBy.set(id, children.filter((child) => !child.voided).length);
    for (const child of children)
      if (!members.has(child.id) && links.parents(child.id)[0]?.id === id) members.set(child.id, child);
  }
  return { members, continuedBy };
}

function visibleMembers(explored: Explored): Node[] {
  return [...explored.members.values()].filter((member) => !member.voided).sort(byTime);
}

const OWED_VERIFICATION: ReadonlySet<string> = new Set(["failed", "not_run", "in_progress"]);

/** What a member still owes; of what was left unverified only the latest's, as a later member may have seen to it. */
function owedThings(member: Node, facts: ThreadMemberFacts, isLatest: boolean): Array<ThreadOwedThing & ThreadKeyRow> {
  const at = { sessionId: member.id, title: member.title, completedAt: member.completedAt };
  const key = { completed_at: member.completedAt, walk_seq: member.walkSeq };
  const status = facts.verification.get(member.id);
  const listed = [
    ...(status !== undefined && OWED_VERIFICATION.has(status) ? [{ kind: "verification" as const, text: status }] : []),
    ...(isLatest ? facts.latestGaps : []).map((gap) => ({ kind: "gap" as const, text: gap })),
    ...[...(facts.pendingDecisions.get(member.id) ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((decision) => ({ kind: "decision" as const, text: decision.text })),
    ...[...(facts.openItems.get(member.id) ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({ kind: "outstanding" as const, text: item.text })),
  ];
  return listed.map((thing, sub) => ({ ...at, ...thing, ...key, sub }));
}

function workspaceOf(checkout: string | undefined): ThreadWorkspace {
  if (checkout === undefined) return { kind: "unrecorded" };
  return checkout === "main" ? { kind: "main" } : { kind: "worktree", name: checkout.slice("linked:".length) };
}

/** How soon a member between a thread's two ends is shown: the lowest first. */
function layerOf(
  member: { owes: boolean } & Pick<ThreadMember, "rejectedDecisionCount" | "continuedByCount" | "knowledgeCount">,
): ThreadMember["layer"] {
  if (member.owes) return 1;
  if (member.rejectedDecisionCount > 0) return 2;
  if (member.continuedByCount >= 2) return 3;
  return member.knowledgeCount > 0 ? 4 : 9;
}

/** A visible member with its facts and layer; `isEnd`: the thread's first or latest. */
function memberOf(
  links: Continuations,
  node: Node,
  explored: Explored,
  facts: ThreadMemberFacts,
  isEnd: boolean,
  gapCount: number,
): ThreadMember {
  const status = facts.verification.get(node.id);
  const openItemCount = facts.openItems.get(node.id)?.length ?? 0;
  const pendingDecisionCount = facts.pendingDecisions.get(node.id)?.length ?? 0;
  const rejectedDecisionCount = facts.rejectedDecisions.get(node.id) ?? 0;
  const continuedByCount = explored.continuedBy.get(node.id) ?? 0;
  const knowledgeCount = facts.knowledge.get(node.id) ?? 0;
  // Gaps are the latest member's alone, and in the owed list they follow its verification.
  const gapsAreCut = gapCount + (OWED_VERIFICATION.has(status ?? "") ? 1 : 0) > THREAD_OWED_BY_MEMBER.defaultLimit;
  return {
    sessionId: node.id,
    title: node.title,
    completedAt: node.completedAt,
    projectId: node.projectId,
    projectName: node.projectName,
    verificationStatus: status ?? "not_supplied",
    layer: isEnd
      ? 0
      : layerOf({
          owes: OWED_VERIFICATION.has(status ?? "") || pendingDecisionCount > 0 || openItemCount > 0,
          rejectedDecisionCount,
          continuedByCount,
          knowledgeCount,
        }),
    openItemCount,
    pendingDecisionCount,
    ...(gapsAreCut ? { gapCount } : {}),
    rejectedDecisionCount,
    continuedByCount,
    knowledgeCount,
    workspace: workspaceOf(facts.checkout.get(node.id)),
    alsoContinues: links
      .parents(node.id)
      .slice(1)
      .filter((other) => !other.voided)
      .map((other) => ({ sessionId: other.id, title: other.title })),
  };
}

/** The shown members of a thread in time order and the folds between them; at most 2k-1 rows. */
function threadRows(members: readonly ThreadMember[]): ThreadRow[] {
  const whole = members.length <= 2 * THREAD_SHOWN_K - 1;
  const shown = new Set(members.filter((member) => whole || member.layer === 0).map((member) => member.sessionId));
  if (!whole) {
    const ranked = members
      .map((member, place) => ({ member, place }))
      .filter(({ member }) => member.layer !== 0 && member.layer !== 9)
      .sort((a, b) => a.member.layer - b.member.layer || b.place - a.place);
    for (const { member } of ranked.slice(0, THREAD_SHOWN_K - 2)) shown.add(member.sessionId);
  }
  const rows: ThreadRow[] = [];
  let folded: ThreadMember[] = [];
  let previous = "";
  for (const member of members) {
    if (!shown.has(member.sessionId)) {
      folded.push(member);
      continue;
    }
    if (folded.length === 1) rows.push({ kind: "session", ...folded[0]! });
    else if (folded.length > 1) rows.push({ kind: "fold", ...foldOf(folded, previous, member.sessionId) });
    folded = [];
    previous = member.sessionId;
    rows.push({ kind: "session", ...member });
  }
  return rows;
}

function owesSomething(member: ThreadMember): boolean {
  return (
    OWED_VERIFICATION.has(member.verificationStatus) || member.openItemCount > 0 || member.pendingDecisionCount > 0
  );
}

function foldOf(members: readonly ThreadMember[], after: string, before: string): ThreadFold {
  return {
    afterSessionId: after,
    beforeSessionId: before,
    count: members.length,
    owedCount: members.filter(owesSomething).length,
    setbackCount: members.filter((member) => member.verificationStatus === "failed" || member.rejectedDecisionCount > 0)
      .length,
    lastAt: members[members.length - 1]!.completedAt,
    allSmooth: members.every((member) => member.layer === 9),
  };
}

function summaryOf(
  explored: Explored,
  visible: readonly Node[],
  facts: ThreadMemberFacts,
  owedCount: number,
): ThreadSummary {
  const first = visible[0]!;
  const latest = visible[visible.length - 1]!;
  return {
    startSessionId: first.id,
    startTitle: first.title,
    latestSessionId: latest.id,
    latestTitle: latest.title,
    latestAt: latest.completedAt,
    latestVerificationStatus: facts.verification.get(latest.id) ?? "not_supplied",
    projectId: latest.projectId,
    projectName: latest.projectName,
    sessionCount: visible.length,
    voidedCount: explored.members.size - visible.length,
    owedCount,
  };
}

/** `latestId` names the member whose gaps are read, for a reader that answers what the thread owes. */
function factsOf(db: DatabaseSync, visible: readonly Node[], latestId?: string): ThreadMemberFacts {
  return readThreadMemberFacts(
    db,
    visible.map((member) => member.id),
    latestId,
  );
}

/** What the thread still owes, newest member first. */
function owedOfThread(visible: readonly Node[], facts: ThreadMemberFacts): Array<ThreadOwedThing & ThreadKeyRow> {
  return [...visible].reverse().flatMap((member, place) => owedThings(member, facts, place === 0));
}

/** The members of a thread with their facts, oldest completion first. */
function membersOf({ links, explored, visible }: OpenThread, facts: ThreadMemberFacts): ThreadMember[] {
  const last = visible.length - 1;
  return visible.map((node, place) =>
    memberOf(links, node, explored, facts, place === 0 || place === last, place === last ? facts.latestGaps.length : 0),
  );
}

/** The thread of a Session of a tracked project, read whole; `not_found` without one, `no_thread` for a single Session. */
function openThread(db: DatabaseSync, sessionId: string): OpenThread | "not_found" | "no_thread" {
  const [row] = readThreadSessions(db, [sessionId]);
  if (row?.project_status !== "tracked") return "not_found";
  const links = linksAsAsked(db);
  const explored = explore(links, nodeOfRow(row));
  const visible = visibleMembers(explored);
  return visible.length < 2 ? "no_thread" : { links, explored, visible };
}

function owedPage(
  db: DatabaseSync,
  sessionId: string,
  things: ReadonlyArray<ThreadOwedThing & ThreadKeyRow>,
  request: { cursor?: string; limit?: number },
): (Page<ThreadOwedThing> & { outcome?: never }) | { outcome: "invalid_cursor"; reason: string } {
  const page = runKeysetRows(db, THREAD_OWED_BY_MEMBER, { ...request, filter: { sessionId } }, (plan) =>
    after(things, plan.from, THREAD_OWED_BY_MEMBER.columns, (row) => [row.completed_at, row.walk_seq, row.sub]),
  );
  if ("outcome" in page) return page;
  return {
    items: (page.items as Array<ThreadOwedThing & ThreadKeyRow>).map(
      ({ completed_at: _at, walk_seq: _seq, sub: _sub, ...thing }) => thing,
    ),
    completeness: page.completeness,
  };
}

/** The rows of an in-memory list, already in the spec's order, that lie after the cursor's key. */
function after<Row>(
  rows: readonly Row[],
  from: readonly CursorValue[] | undefined,
  columns: ReadonlyArray<{ direction: "asc" | "desc" }>,
  keyOf: (row: Row) => CursorValue[],
): Iterator<Row> {
  const later = (row: Row) => {
    const key = keyOf(row);
    for (const [index, column] of columns.entries()) {
      if (key[index] === from![index]) continue;
      return key[index]! > from![index]! === (column.direction === "asc");
    }
    return false;
  };
  return (from === undefined ? rows : rows.filter(later))[Symbol.iterator]();
}

/**
 * A thread by any member's id: its rows, its counts and the first page of what it still owes, in one read transaction.
 */
export function readThread(db: DatabaseSync, sessionId: string): ThreadResult {
  return runReadTransaction(db, () => {
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: opened, sessionId };
    const { explored, visible } = opened;
    const facts = factsOf(db, visible, visible.at(-1)!.id);
    const things = owedOfThread(visible, facts);
    const owed = owedPage(db, sessionId, things, {});
    if (owed.outcome !== undefined) throw new Error("A first page has no cursor to refuse.");
    return {
      outcome: "thread",
      sessionId,
      thread: {
        ...summaryOf(explored, visible, facts, things.length),
        rows: threadRows(membersOf(opened, facts)),
      },
      owed,
    };
  });
}

/** A later page of what a thread still owes. */
export function readThreadOwed(
  db: DatabaseSync,
  request: { sessionId: string; cursor?: string; limit?: number },
): ThreadOwedPageResult {
  return runReadTransaction(db, () => {
    const { sessionId, ...paging } = request;
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: "not_found", sessionId };
    const { visible } = opened;
    const things = owedOfThread(visible, factsOf(db, visible, visible.at(-1)!.id));
    const page = owedPage(db, sessionId, things, paging);
    if (page.outcome !== undefined) return page;
    return { outcome: "thread_owed_page", sessionId, total: things.length, ...page };
  });
}

/** One page of the members between two Sessions of a thread, both excluded. */
export function readThreadSegment(
  db: DatabaseSync,
  request: { sessionId: string; after: string; before: string; cursor?: string; limit?: number },
): ThreadSegmentPageResult {
  return runReadTransaction(db, () => {
    const { sessionId } = request;
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: "not_found", sessionId };
    const { visible } = opened;
    const lower = visible.findIndex((member) => member.id === request.after);
    const upper = visible.findIndex((member) => member.id === request.before);
    if (lower < 0 || upper < 0) return { outcome: "not_found", sessionId };
    const members = membersOf(opened, factsOf(db, visible))
      .map((member, place) => ({ ...member, completed_at: member.completedAt, walk_seq: visible[place]!.walkSeq }))
      .slice(lower + 1, upper);
    const filter: KeysetFilter = { sessionId, after: request.after, before: request.before };
    const page = runKeysetRows(
      db,
      THREAD_SEGMENT_BY_COMPLETED,
      { cursor: request.cursor, limit: request.limit, filter },
      (plan) =>
        after(members, plan.from, THREAD_SEGMENT_BY_COMPLETED.columns, (row) => [row.completed_at, row.walk_seq]),
    );
    if ("outcome" in page) return page;
    return {
      outcome: "thread_segment_page",
      sessionId,
      items: (page.items as typeof members).map(({ completed_at: _at, walk_seq: _seq, ...member }) => member),
      completeness: page.completeness,
    };
  });
}

/** Every thread of the history. Following upstream leads each Session to one start, so the threads share no member. */
function everyThread(db: DatabaseSync): OpenThread[] {
  const { links, nodes } = everyLink(db);
  const seen = new Set<string>();
  const threads: OpenThread[] = [];
  for (const node of nodes) {
    if (seen.has(node.id)) continue;
    const explored = explore(links, node);
    for (const id of explored.members.keys()) seen.add(id);
    const visible = visibleMembers(explored);
    if (visible.length >= 2) threads.push({ links, explored, visible });
  }
  return threads;
}

/** Of the project its latest member is in; `q` is found in the title of its first or latest member. */
function isListed({ visible }: OpenThread, { projectId, q }: { projectId?: string; q?: string }): boolean {
  const ends = [visible[0]!, visible.at(-1)!];
  if (projectId !== undefined && ends[1]!.projectId !== projectId) return false;
  const words = q?.toLowerCase();
  return !words || ends.some(({ title }) => title.toLowerCase().includes(words));
}

/**
 * The threads, newest latest member first, and how many there are, in one snapshot. The total needs every thread, so
 * each page finds all of them, in time and rows proportional to the live links and the Sessions they join; what a thread
 * owes is read for the page's threads only.
 */
export function readThreads(
  db: DatabaseSync,
  request: { projectId?: string; q?: string; cursor?: string; limit?: number } = {},
): ThreadListResult {
  return runReadTransaction(db, () => {
    const { projectId, q, ...paging } = request;
    const filter: KeysetFilter = { ...(projectId === undefined ? {} : { projectId }), ...(q ? { q } : {}) };
    const threads = everyThread(db)
      .filter((thread) => isListed(thread, request))
      .map((thread) => {
        const latest = thread.visible.at(-1)!;
        return { ...thread, latest, completed_at: latest.completedAt, walk_seq: latest.walkSeq };
      })
      .sort((a, b) => byTime(b.latest, a.latest));
    const page = runKeysetRows(db, THREADS_BY_LATEST, { ...paging, filter }, (plan) =>
      after(threads, plan.from, THREADS_BY_LATEST.columns, (row) => [row.completed_at, row.walk_seq]),
    );
    if ("outcome" in page) return page;
    const items = (page.items as typeof threads).map(({ explored, visible, latest }) => {
      const facts = factsOf(db, visible, latest.id);
      return summaryOf(explored, visible, facts, owedOfThread(visible, facts).length);
    });
    return { outcome: "threads_page", total: threads.length, items, completeness: page.completeness };
  });
}
