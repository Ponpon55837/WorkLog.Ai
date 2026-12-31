// What the stored rows of one project say, read without the product's queries, and where its answers differ from that.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Answered } from "../../helpers/entry-computer.js";
import { send } from "../../helpers/mcp-write-entries.js";
import type { Pc } from "../../storage/rt-p4-core/world.js";

export type Row = Record<string, string | number | null>;
export interface Closing {
  closedBy: string;
  closingDoubt?: string;
}
export type ItemStatus = "pending" | "completed" | "not_needed";
const ITEM_STATUSES: readonly ItemStatus[] = ["pending", "completed", "not_needed"];
const PAGE_SIZE = 3;

/** Every table that holds what somebody wrote in the project. */
const TEXT_TABLES = [
  ...["sessions", "session_decisions", "outstanding_items", "outstanding_item_events", "evidence"],
  ...["knowledge", "knowledge_audit", "knowledge_pages", "knowledge_page_versions"],
];
const OF_SESSIONS = ["work_events", "session_verification_updates"];

/** What orders the rows a seed picks from: an id is another one in every run. */
const ORDER: Readonly<Record<string, string>> = {
  sessions: "idempotency_key",
  knowledge: "idempotency_key",
  outstanding_items: "text",
  session_decisions: "text",
};

export const rowsOf = ({ db, projectId }: Pc, table: string): Row[] =>
  db.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY ${ORDER[table] ?? "id"}`).all(projectId) as Row[];

/** All of it, as one text: what a word is looked for in, and what a call that writes nothing leaves the same. */
export function recordText(pc: Pc): string {
  const ofSessions = OF_SESSIONS.map((table) =>
    pc.db
      .prepare(`SELECT * FROM ${table} WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?) ORDER BY id`)
      .all(pc.projectId),
  );
  return JSON.stringify([TEXT_TABLES.map((table) => rowsOf(pc, table)), ofSessions]);
}

interface Stored {
  sessions: Map<string, Row>;
  items: Row[];
  events: Row[];
  decisions: Row[];
  knowledge: Row[];
  /** The Sessions a cleanup verdict rests on, and how many they were. */
  verdicts: Map<string, { count: number; sessions: string[] }>;
}

function stored(pc: Pc): Stored {
  const evidence = pc.db
    .prepare(
      `SELECT v.id, v.evidence_count AS count, e.session_id AS session FROM outstanding_cleanup_proposals v
       LEFT JOIN outstanding_cleanup_proposal_evidence e ON e.proposal_id = v.id WHERE v.project_id = ?`,
    )
    .all(pc.projectId) as Row[];
  const verdicts: Stored["verdicts"] = new Map();
  for (const { id, count, session } of evidence) {
    const verdict = verdicts.get(String(id)) ?? { count: Number(count), sessions: [] };
    if (session !== null) verdict.sessions.push(String(session));
    verdicts.set(String(id), verdict);
  }
  return {
    sessions: new Map(rowsOf(pc, "sessions").map((row) => [String(row.id), row])),
    items: rowsOf(pc, "outstanding_items"),
    events: rowsOf(pc, "outstanding_item_events"),
    decisions: rowsOf(pc, "session_decisions"),
    knowledge: rowsOf(pc, "knowledge"),
    verdicts,
  };
}

const stands = (at: Stored, id: unknown): boolean => at.sessions.get(String(id))?.voided_at === null;

function kindOf(event: Row, item: Row): string {
  if (event.cleanup_proposal_id !== null) return "cleanup_review";
  if (event.source !== "agent") return "user";
  if (event.actor_session_id !== item.source_session_id) return "later_session";
  return item.status === "completed" ? "self_reported" : "source_session";
}

/** The events that may have given a closed item its status: the last ones not after its row, of one instant. */
function lastEvents({ events }: Stored, item: Row): Row[] {
  const before = events.filter(
    (event) =>
      event.item_id === item.id &&
      event.to_status === item.status &&
      String(event.created_at) <= String(item.updated_at),
  );
  const last = before
    .map(({ created_at: at }) => String(at))
    .sort()
    .at(-1);
  return before.filter((event) => event.created_at === last);
}

function verdictStands(at: Stored, id: unknown): boolean {
  const verdict = at.verdicts.get(String(id));
  return verdict !== undefined && verdict.sessions.filter((session) => stands(at, session)).length === verdict.count;
}

export function closingOf(at: Stored, item: Row): Closing {
  const last = lastEvents(at, item);
  const kinds = new Set(last.map((event) => kindOf(event, item)));
  const actors = new Set(last.map((event) => event.actor_session_id));
  if (last.length === 0) return { closedBy: "unknown", closingDoubt: "no_event" };
  if (kinds.size > 1) return { closedBy: "unknown", closingDoubt: "several" };
  const [closedBy] = [...kinds] as [string];
  if (closedBy === "cleanup_review")
    return last.every((event) => verdictStands(at, event.cleanup_proposal_id))
      ? { closedBy }
      : { closedBy, closingDoubt: "voided" };
  if (closedBy !== "later_session" && closedBy !== "self_reported") return { closedBy };
  if (actors.size > 1) return { closedBy, closingDoubt: "several" };
  const [actor] = [...actors];
  if (!at.sessions.has(String(actor))) return { closedBy, closingDoubt: "closer_not_here" };
  return stands(at, actor) ? { closedBy } : { closedBy, closingDoubt: "voided" };
}

export type Tell = (kind: string, text: string) => void;

interface Listed {
  items: Answered[];
  total: number;
}
const DECISION_ORIGINS = ["user_requested", "agent_autonomous"] as const;
const KNOWLEDGE_STATUSES = ["active", "archived"] as const;
type DecisionOrigin = (typeof DECISION_ORIGINS)[number];
type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

/** What one entry says of the project: every list walked to its end. */
export interface Answers {
  who: "person" | "agent";
  items: Record<ItemStatus, Listed>;
  decisions: Record<DecisionOrigin, Listed & { followUpCounts?: Record<string, number> }>;
  knowledge: Record<KnowledgeStatus, Listed>;
}

const fromList = <Name extends string, Value>(names: readonly Name[], read: (name: Name) => Value) =>
  Object.fromEntries(names.map((name) => [name, read(name)])) as Record<Name, Value>;

/** Pages of a list the web shows, which tells its total beside each. */
function walked(read: (page: number) => Answered): Listed {
  const first = read(1);
  const { total } = first.pageInfo;
  const items: Answered[] = [...first.items];
  for (let page = 2; (page - 1) * PAGE_SIZE < total; page += 1) items.push(...read(page).items);
  return { items, total };
}

export function personAnswers({ store, projectId }: Pc): Answers {
  const pages = (page: number) => ({ projectId, page, pageSize: PAGE_SIZE });
  return {
    who: "person",
    items: fromList(ITEM_STATUSES, (status) =>
      walked((page) => store.listOutstandingItems({ ...pages(page), status })),
    ),
    decisions: fromList(
      DECISION_ORIGINS,
      (origin) =>
        store.listSessionDecisions({
          projectId,
          origin,
          status: "all",
          limit: 100,
        }) as Answers["decisions"][typeof origin],
    ),
    knowledge: fromList(KNOWLEDGE_STATUSES, (status) =>
      walked((page) => store.searchKnowledge({ ...pages(page), status })),
    ),
  };
}

/** An Agent's list, continued by its cursor. */
async function continued(client: Client, name: string, input: object): Promise<Listed> {
  const items: Answered[] = [];
  let first: Answered | undefined;
  let cursor: string | undefined;
  do {
    const { failed, body } = await send(client, name, { ...input, ...(cursor ? { cursor } : {}) });
    if (failed) throw new Error(`${name}: ${JSON.stringify(body)}`);
    const page = body as Answered;
    first ??= page;
    items.push(...page.items);
    cursor = page.completeness?.nextCursor;
  } while (cursor);
  return { ...first, items, total: first.total };
}

export async function agentAnswers({ root: projectRoot }: Pc, client: Client): Promise<Answers> {
  const read = async <Name extends string>(names: readonly Name[], name: string, input: (one: Name) => object) => {
    const lists = await Promise.all(names.map((one) => continued(client, name, { projectRoot, ...input(one) })));
    return fromList(names, (one) => lists[names.indexOf(one)]!);
  };
  return {
    who: "agent",
    items: await read(ITEM_STATUSES, "work_list_outstanding_items", (status) => ({ status, limit: PAGE_SIZE })),
    decisions: await read(DECISION_ORIGINS, "work_list_decisions", (origin) => ({ origin, status: "all" })),
    knowledge: await read(KNOWLEDGE_STATUSES, "work_search_knowledge", (status) => ({ status, limit: PAGE_SIZE })),
  };
}

const idsOf = (rows: ReadonlyArray<{ id?: unknown }>): string =>
  rows
    .map(({ id }) => String(id))
    .sort()
    .join();

/** A list has the rows it is of, each once, and its total is their number. */
function checkListed(name: string, { items, total }: Listed, right: readonly Row[], tell: Tell): void {
  if (total !== right.length) tell("total", `${name}: ${total} for ${right.length}`);
  if (idsOf(items) !== idsOf(right)) tell("listed", `${name}: ${items.length} for ${right.length}`);
}

function checkItems(at: Stored, { items }: Answers, tell: Tell): void {
  for (const status of ITEM_STATUSES) {
    const right = at.items.filter((item) => item.status === status && stands(at, item.source_session_id));
    checkListed(`items ${status}`, items[status], right, tell);
    if (status === "pending") continue;
    for (const { id, closedBy, closingDoubt } of items[status].items) {
      const item = at.items.find((one) => one.id === id);
      const closing = item && closingOf(at, item);
      if (closing?.closedBy !== closedBy || closing?.closingDoubt !== closingDoubt)
        tell("closed by", `${closedBy} ${closingDoubt} for ${JSON.stringify(closing)}`);
    }
  }
}

/** What a decision left is open while an item is, and settled only where every closing stands. */
function checkFollowUp(at: Stored, { state, parts, left }: Answered, tell: Tell): void {
  const named = ((parts ?? left ?? []) as Answered[]).map(({ itemId }) => itemId);
  const rows = at.items.filter(({ id }) => named.includes(id));
  const pending = rows.some((item) => item.status === "pending");
  // Two that closed it in one instant leave open which did, not whether it was done.
  const doubted = rows.some(
    (item) => item.status !== "pending" && ![undefined, "several"].includes(closingOf(at, item).closingDoubt),
  );
  if (pending !== (state === "open")) tell("follow-up", `${state}, and an item is ${pending ? "" : "not "}pending`);
  if (!pending && doubted && state !== "unknown") tell("follow-up", `${state} on a closing that does not stand`);
}

function checkDecisions(at: Stored, { decisions }: Answers, tell: Tell): void {
  for (const origin of DECISION_ORIGINS) {
    const list = decisions[origin];
    const right = at.decisions.filter(
      (row) => row.origin === origin && row.retired_at === null && stands(at, row.session_id),
    );
    checkListed(`decisions ${origin}`, list, right, tell);
    if (origin === "agent_autonomous") continue;
    const { doneSelfReported: _part, ...states } = list.followUpCounts!;
    const counted = Object.values(states).reduce((sum, count) => sum + count, 0);
    if (counted !== right.length) tell("total", `states ${counted} for ${right.length}`);
    for (const { followUp } of list.items) checkFollowUp(at, followUp, tell);
  }
}

function checkKnowledge(at: Stored, { knowledge }: Answers, tell: Tell): void {
  for (const status of KNOWLEDGE_STATUSES) {
    const right = at.knowledge.filter((row) => row.status === status);
    checkListed(`knowledge ${status}`, knowledge[status], right, tell);
    for (const { id, sourceState } of knowledge[status].items) {
      const source = right.find((row) => row.id === id)?.session_id ?? null;
      const gone = source !== null && !stands(at, source);
      if (gone !== (sourceState === "voided")) tell("source", `${sourceState} where the source stands: ${!gone}`);
    }
  }
}

/** Compares what an entry answered with the rows as they are now. */
export function checkAnswers(pc: Pc, answers: Answers, tell: Tell): void {
  const at = stored(pc);
  const told: Tell = (kind, text) => tell(kind, `${pc.name}, ${answers.who}: ${text}`);
  for (const check of [checkItems, checkDecisions, checkKnowledge]) check(at, answers, told);
}
