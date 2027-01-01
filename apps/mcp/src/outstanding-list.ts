import {
  addedLength,
  AGENT_ANSWER_CHARACTERS,
  fitAnswer,
  fittedBudget,
  itemWeight,
  KEYSET_CURSOR_SHAPES,
  listFrameLength,
  WIDEST_INTEGER,
  type AgentOutstandingItem,
  type ClosingSession,
  type OutstandingItem,
  type OutstandingItemFrame,
  type SessionSource,
} from "@work-intelligence/core";
import type { mcpOutstandingItemListQuerySchema } from "@work-intelligence/schema";
import { truncateAtCodeUnitLimit } from "@work-intelligence/shared";
import type { AgentStore } from "@work-intelligence/storage";
import type { z } from "zod";
import { TEXT_ROW } from "./answer-rows.js";

const OUTSTANDING_ITEM_TEXT_LENGTH = 4_000;

/**
 * An outstanding item as the Agent's list shows it: its text up to 4,000 characters (`textTruncated` when cut; storage
 * keeps the whole text), without the status the answer says once, the fields of its Sessions the page's dictionary says
 * once (`sessionsOf`) and the project fields, which are the answer's or the Session's.
 * @internal test-only: exported for the test that holds it to the lightest item `limit` is derived from.
 */
export function agentOutstandingItem(item: OutstandingItem): AgentOutstandingItem {
  const {
    status: _status,
    sourceSessionTitle: _title,
    sourceSessionCompletedAt: _completedAt,
    projectId: _projectId,
    projectName: _projectName,
    closedBySession,
    closedByReview: _closedByReview,
    updatedAt,
    ...rest
  } = item;
  const boundedText = truncateAtCodeUnitLimit(rest.text, OUTSTANDING_ITEM_TEXT_LENGTH);
  return {
    ...rest,
    ...(closedBySession ? { closedBySessionId: closedBySession.id } : {}),
    ...(updatedAt === rest.createdAt ? {} : { updatedAt }),
    text: boundedText.text,
    ...(boundedText.truncated ? { textTruncated: true as const } : {}),
  };
}

/** No source is wider: Git names a worktree by one directory's name, at most 255 characters that JSON writes as they are. */
const WIDEST_SOURCE: SessionSource = `linked:${"x".repeat(255)}`;

/** What a page says once of a Session: of a source its checkout and project, of a closer its verification now. */
type SessionEntry = {
  title: string;
  completedAt: string;
  checkout?: SessionSource;
  projectId?: string;
  projectName?: string;
  verification?: ClosingSession["verification"];
  unreadable?: ClosingSession["unreadable"];
};
type NamedSession = { id: string } & SessionEntry;

/** The Sessions an item names: its source, and the one that closed it where that is another. */
function sessionsOf(
  item: OutstandingItem,
  projectAtTop: boolean,
  checkout: SessionSource,
): { session: NamedSession; closer?: NamedSession } {
  const { closedBySession: closer, sourceSessionId: id } = item;
  const session = {
    id,
    title: item.sourceSessionTitle,
    completedAt: item.sourceSessionCompletedAt,
    checkout,
    ...(projectAtTop ? {} : { projectId: item.projectId, projectName: item.projectName }),
  };
  if (!closer) return { session };
  return closer.id === id
    ? {
        session: {
          ...session,
          verification: closer.verification,
          ...(closer.unreadable ? { unreadable: closer.unreadable } : {}),
        },
      }
    : { session, closer: { ...closer } };
}

/**
 * The dictionary of a page: an entry for each Session, by its stored id, under the id its first row shows. `add` puts
 * the fields an entry lacks and answers how many characters the page grows by, so what a page is weighed with is what
 * it is written with.
 */
class SessionDictionary {
  private readonly entries = new Map<string, { shownId: string; entry: SessionEntry }>();

  public add(storedId: string, { id, ...entry }: NamedSession): number {
    const held = this.entries.get(storedId);
    const next = { shownId: held?.shownId ?? id, entry: { ...held?.entry, ...entry, ...held?.entry } };
    this.entries.set(storedId, next);
    return this.width(next) - (held ? this.width(held) : 0);
  }

  /** Built from entries, not assigned: an imported Session may be named `__proto__`. */
  public toObject(): Record<string, SessionEntry> {
    return Object.fromEntries([...this.entries.values()].map(({ shownId, entry }) => [shownId, entry]));
  }

  private width({ shownId, entry }: { shownId: string; entry: SessionEntry }): number {
    return addedLength({ [shownId]: entry });
  }
}

/** The answer of `work_list_outstanding_items`, each page filled up to the answer's size with its Sessions said once. */
export function listOutstandingItems(store: AgentStore, input: z.output<typeof mcpOutstandingItemListQuerySchema>) {
  const projectAtTop = input.projectRoot !== undefined;
  const { status } = input;
  const frame = ({ project, total, warnings }: OutstandingItemFrame) =>
    listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds, {
      ...(projectAtTop && project ? { project } : {}),
      ...(total === undefined ? {} : { total }),
    }) +
    addedLength({ status, warnings }) +
    // The dictionary's braces: each entry counts the separator before it, which the first one does not take.
    addedLength({ sessions: {} }) -
    1;
  // A row is fitted as the item with the entries of its own Sessions, which is never narrower than the parts: so the
  // first row of a page fits with its dictionary, however wide the Sessions' titles are. An entry's id is a text of
  // the row too: an imported id too wide to show is cut as the item's `sourceSessionId` is, and so is its key.
  const { budget, row } = fittedBudget({
    capacity: AGENT_ANSWER_CHARACTERS,
    frame,
    // Only the first page has a total; its widest is counted on every page, so a row has the same room on each.
    rowFrame: (framed) => frame({ ...framed, total: WIDEST_INTEGER }),
    row: ({ item, checkout }: { item: OutstandingItem; checkout: SessionSource }) => ({
      ...agentOutstandingItem(item),
      ...sessionsOf(item, projectAtTop, checkout),
    }),
    form: TEXT_ROW,
  });
  const sources = store.sessionSources();
  /** The rows of a page and its dictionary, with the source of each Session, which the page reads once. */
  const pageOf = (page: readonly OutstandingItem[]) => {
    const checkouts = sources.of(page.map((stored) => stored.sourceSessionId));
    const sessions = new SessionDictionary();
    const rows = page.map((stored) => {
      const { session, closer, ...item } = row({ item: stored, checkout: checkouts.get(stored.sourceSessionId)! });
      const added =
        sessions.add(stored.sourceSessionId, session) + (closer ? sessions.add(stored.closedBySession!.id, closer) : 0);
      return { item, weight: itemWeight(item) + added };
    });
    return { rows, sessions };
  };
  const result = store.walkOutstandingItems({
    ...input,
    budget: {
      ...budget,
      // A lower bound of a row: without the dictionary entries, which only a Session's first item of a page brings, and
      // cut as beside the widest source, which is known only once the page is read.
      weigh: (stored) => {
        const { session: _session, closer: _closer, ...item } = row({ item: stored, checkout: WIDEST_SOURCE });
        return itemWeight(item);
      },
      exact: (items) => pageOf(items).rows.map(({ weight }) => weight),
    },
  });
  if (result.outcome !== "outstanding_items") return result;
  const { outcome, project, items, completeness, total, warnings } = result;
  const { rows, sessions } = pageOf(items);
  const answer = {
    outcome,
    status,
    ...(projectAtTop && project ? { project } : {}),
    sessions: sessions.toObject(),
    items: rows.map(({ item }) => item),
    completeness,
    ...(total === undefined ? {} : { total }),
    warnings,
  };
  return fitAnswer(answer, ["sessions", "items"]);
}
