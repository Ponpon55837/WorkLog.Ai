import type { DatabaseSync } from "node:sqlite";
import { missingTerms, parseListSearchTerms } from "@work-intelligence/core";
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
import type { DataRevisionCache } from "./data-revision-cache.js";
import type { CursorValue } from "./query/cursor-codec.js";
import { runKeysetRows, type KeysetFilter, type KeysetPlan } from "./query/keyset.js";
import {
  THREAD_OWED_BY_MEMBER,
  THREAD_SEGMENT_BY_COMPLETED,
  THREADS_BY_LATEST,
  type SessionKeyRow,
  type ThreadKeyRow,
} from "./query/keyset-specs.js";
import {
  continuationReader,
  readContinuationsOf,
  type ContinuationRow,
  type LinkCandidate,
} from "./query/link-candidates.js";
import {
  readThreadMemberFacts,
  readThreadSessions,
  type ThreadMemberFacts,
  type ThreadSessionRow,
} from "./query/thread-reads.js";
import { hasFewLinks, linkedSessionsByCompleted, linkedSessions, readThreadStarts } from "./query/thread-starts.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { shownState, STATE_MEANINGS } from "./session-verification.js";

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

/** The live links around some Sessions, however far they lead on. */
interface Around extends Continuations {
  /** The Session received a link and made none, whatever the Sessions at the other ends are. */
  isStart(id: string): boolean;
}

/** Read in three statements a step. */
function linksAround(db: DatabaseSync, given: readonly Node[]): Around {
  const nodes = new Map(given.map((node) => [node.id, node]));
  const rows = new Map<number, ContinuationRow>();
  const met = new Set(nodes.keys());
  for (let step = [...nodes.keys()]; step.length > 0;) {
    const next: string[] = [];
    for (const row of readContinuationsOf(db, step)) {
      rows.set(row.walk_seq, row);
      for (const id of [row.session_id, row.related_session_id]) {
        if (met.has(id)) continue;
        met.add(id);
        next.push(id);
      }
    }
    const read = trackedNodes(db, next);
    for (const node of read) nodes.set(node.id, node);
    step = read.map(({ id }) => id);
  }
  const parents = new Map<string, Node[]>();
  const children = new Map<string, Node[]>();
  const add = (side: Map<string, Node[]>, id: string, node: Node | undefined) => {
    const known = side.get(id) ?? [];
    side.set(id, known);
    if (node) known.push(node);
  };
  for (const link of [...rows.values()].sort((a, b) => a.walk_seq - b.walk_seq)) {
    add(parents, link.session_id, nodes.get(link.related_session_id));
    add(children, link.related_session_id, nodes.get(link.session_id));
  }
  return {
    parents: (id) => parents.get(id) ?? [],
    children: (id) => children.get(id) ?? [],
    isStart: (id) => children.has(id) && !parents.has(id),
  };
}

function trackedNodes(db: DatabaseSync, ids: readonly string[]): Node[] {
  if (ids.length === 0) return [];
  return [...readThreadSessions(db, ids)].filter((row) => row.project_status === "tracked").map(nodeOfRow);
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

/** What a member still owes; of what was left unverified only the latest's, as a later member may have seen to it. */
function owedThings(member: Node, facts: ThreadMemberFacts, isLatest: boolean): Array<ThreadOwedThing & ThreadKeyRow> {
  const at = { sessionId: member.id, title: member.title, completedAt: member.completedAt };
  const key = { completed_at: member.completedAt, walk_seq: member.walkSeq };
  const state = facts.verification.get(member.id) ?? "not_supplied";
  const listed = [
    ...(STATE_MEANINGS[state].owes ? [{ kind: "verification" as const, text: state }] : []),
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
  const state = facts.verification.get(node.id) ?? "not_supplied";
  const { verification: status, marks } = shownState(state);
  const { owes } = STATE_MEANINGS[state];
  const openItemCount = facts.openItems.get(node.id)?.length ?? 0;
  const pendingDecisionCount = facts.pendingDecisions.get(node.id)?.length ?? 0;
  const rejectedDecisionCount = facts.rejectedDecisions.get(node.id) ?? 0;
  const continuedByCount = explored.continuedBy.get(node.id) ?? 0;
  const knowledgeCount = facts.knowledge.get(node.id) ?? 0;
  // Gaps are the latest member's alone, and in the owed list they follow its verification.
  const gapsAreCut = gapCount + (owes ? 1 : 0) > THREAD_OWED_BY_MEMBER.defaultLimit;
  return {
    sessionId: node.id,
    title: node.title,
    completedAt: node.completedAt,
    projectId: node.projectId,
    projectName: node.projectName,
    verificationStatus: status,
    ...marks,
    layer: isEnd
      ? 0
      : layerOf({
          owes: owes || pendingDecisionCount > 0 || openItemCount > 0,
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
    STATE_MEANINGS[member.unreadable ? "unreadable" : member.verificationStatus].owes ||
    member.openItemCount > 0 ||
    member.pendingDecisionCount > 0
  );
}

/** What a count over members says of those whose verification nobody can read. */
function unreadableAmong(isUnreadable: readonly boolean[]): Pick<ThreadSummary, "unreadableSessions"> {
  const count = isUnreadable.filter(Boolean).length;
  return count > 0 ? { unreadableSessions: count } : {};
}

const unreadableOf = ({ verification }: ThreadMemberFacts) =>
  unreadableAmong([...verification.values()].map((state) => state === "unreadable"));

function foldOf(members: readonly ThreadMember[], after: string, before: string): ThreadFold {
  return {
    afterSessionId: after,
    beforeSessionId: before,
    count: members.length,
    owedCount: members.filter(owesSomething).length,
    setbackCount: members.filter((member) => member.verificationStatus === "failed" || member.rejectedDecisionCount > 0)
      .length,
    ...unreadableAmong(members.map((member) => member.unreadable !== undefined)),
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
  const { verification, marks } = shownState(facts.verification.get(latest.id) ?? "not_supplied");
  return {
    startSessionId: first.id,
    startTitle: first.title,
    latestSessionId: latest.id,
    latestTitle: latest.title,
    latestAt: latest.completedAt,
    latestVerificationStatus: verification,
    ...marks,
    projectId: latest.projectId,
    projectName: latest.projectName,
    sessionCount: visible.length,
    voidedCount: explored.members.size - visible.length,
    owedCount,
    ...unreadableOf(facts),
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
    const facts = factsOf(db, visible, visible.at(-1)!.id);
    const things = owedOfThread(visible, facts);
    const page = owedPage(db, sessionId, things, paging);
    if (page.outcome !== undefined) return page;
    return { outcome: "thread_owed_page", sessionId, total: things.length, ...unreadableOf(facts), ...page };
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

/** What a list of threads is asked for; `words` are those of a search. */
interface ThreadQuery {
  projectId?: string;
  words?: readonly string[];
}

/** The threads `nodes` are in, each once: following upstream leads a Session to one start. */
function threadsOf(links: Continuations, nodes: readonly Node[]): OpenThread[] {
  const seen = new Set<string>();
  const threads: OpenThread[] = [];
  for (const node of nodes) {
    if (seen.has(node.id)) continue;
    const explored = explore(links, node);
    for (const member of explored.members.keys()) seen.add(member);
    threads.push({ links, explored, visible: visibleMembers(explored) });
  }
  return threads;
}

/** Two visible members or more; of the project its latest is in; each word is in the title of its first or its latest. */
function isListed({ visible }: OpenThread, { projectId, words = [] }: ThreadQuery): boolean {
  if (visible.length < 2) return false;
  const ends = [visible[0]!, visible.at(-1)!];
  if (projectId !== undefined && ends[1]!.projectId !== projectId) return false;
  const titles = ends.map(({ title }) => title);
  return missingTerms(words, titles).length === 0;
}

/** The links tell a thread by its start; the threads they can tell wrong are walked, and counted as they are. */
function countThreads(db: DatabaseSync, fewLinks: boolean, projectId: string | undefined): number {
  const { count, doubted } = readThreadStarts(db, fewLinks, projectId);
  const nodes = trackedNodes(db, doubted);
  const links = linksAround(db, nodes);
  return threadsOf(links, nodes).reduce((total, thread) => {
    const starts = [...thread.explored.members.values()].filter(
      (member) => links.isStart(member.id) && (projectId === undefined || member.projectId === projectId),
    );
    return total - starts.length + Number(isListed(thread, { projectId }));
  }, count);
}

type ListedThread = OpenThread & SessionKeyRow;

function placed(thread: OpenThread): ListedThread {
  const latest = thread.visible.at(-1)!;
  return { ...thread, completed_at: latest.completedAt, walk_seq: latest.walkSeq };
}

/** The threads after the plan's place, newest latest member first: each is told at that member, and passed at any other. */
function* threadsByLatest(
  db: DatabaseSync,
  plan: KeysetPlan,
  fewLinks: boolean,
  projectId: string | undefined,
): Generator<ListedThread, void, undefined> {
  const links = linksAsAsked(db);
  const passed = new Set<string>();
  for (const { id } of linkedSessionsByCompleted(db, plan, fewLinks, projectId)) {
    if (passed.has(id)) continue;
    const explored = explore(links, trackedNodes(db, [id])[0]!);
    for (const member of explored.members.keys()) passed.add(member);
    const visible = visibleMembers(explored);
    if (visible.length >= 2 && visible.at(-1)!.id === id) yield placed({ links, explored, visible });
  }
}

/** The threads whose first and latest titles hold every word, newest first: titles are in no index, so each is read. */
function threadsNamed(db: DatabaseSync, query: ThreadQuery & { words: readonly string[] }): ListedThread[] {
  const { words } = query;
  const holdsOne = (title: string) => missingTerms(words, [title]).length < words.length;
  const named: Node[] = [];
  for (const row of linkedSessions(db))
    if (row.project_status === "tracked" && row.voided_at === null && holdsOne(row.title)) named.push(nodeOfRow(row));
  return threadsOf(linksAround(db, named), named)
    .filter((thread) => isListed(thread, query))
    .map(placed)
    .sort((a, b) => byTime(b.visible.at(-1)!, a.visible.at(-1)!));
}

/**
 * The threads, newest latest member first, and how many there are, in one snapshot. `totals` keeps the count, which
 * passes over every live link, for the other pages of the same data.
 */
export function readThreads(
  db: DatabaseSync,
  totals: DataRevisionCache<number>,
  request: { projectId?: string; q?: string; cursor?: string; limit?: number } = {},
): ThreadListResult {
  return runReadTransaction(db, () => {
    const { projectId, q, ...paging } = request;
    const filter: KeysetFilter = { ...(projectId === undefined ? {} : { projectId }), ...(q ? { q } : {}) };
    const words = parseListSearchTerms(q ?? "").terms;
    const named = words.length > 0 ? threadsNamed(db, { projectId, words }) : undefined;
    const fewLinks = !named && hasFewLinks(db);
    const page = runKeysetRows<SessionKeyRow>(db, THREADS_BY_LATEST, { ...paging, filter }, (plan) =>
      named
        ? after(named, plan.from, THREADS_BY_LATEST.columns, (row) => [row.completed_at, row.walk_seq])
        : threadsByLatest(db, plan, fewLinks, projectId),
    );
    if ("outcome" in page) return page;
    const items = (page.items as ListedThread[]).map(({ explored, visible }) => {
      const facts = factsOf(db, visible, visible.at(-1)!.id);
      return summaryOf(explored, visible, facts, owedOfThread(visible, facts).length);
    });
    return {
      outcome: "threads_page",
      total: named?.length ?? totals.get(projectId ?? "", () => countThreads(db, fewLinks, projectId)),
      items,
      completeness: page.completeness,
    };
  });
}
