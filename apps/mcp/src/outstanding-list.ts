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
 * keeps the whole text), without the status the answer says once, the Session fields its page's dictionary says once
 * (`agentOutstandingSession`) and the project fields, which are the answer's or the Session's.
 * @internal test-only: exported for the test that holds it to the lightest item `limit` is derived from.
 */
export function agentOutstandingItem(item: OutstandingItem): AgentOutstandingItem {
  const {
    status: _status,
    sourceSessionTitle: _title,
    sourceSessionCompletedAt: _completedAt,
    projectId: _projectId,
    projectName: _projectName,
    closedBySession: _closedBySession,
    closedByReview: _closedByReview,
    updatedAt,
    ...rest
  } = item;
  const boundedText = truncateAtCodeUnitLimit(rest.text, OUTSTANDING_ITEM_TEXT_LENGTH);
  return {
    ...rest,
    ...(updatedAt === rest.createdAt ? {} : { updatedAt }),
    text: boundedText.text,
    ...(boundedText.truncated ? { textTruncated: true as const } : {}),
  };
}

/** No source is wider: Git names a worktree by one directory's name, at most 255 characters that JSON writes as they are. */
const WIDEST_SOURCE: SessionSource = `linked:${"x".repeat(255)}`;

/** What every item of one source Session shares, said once a page under the Session's id. */
function agentOutstandingSession(item: OutstandingItem, projectAtTop: boolean, checkout: SessionSource) {
  return {
    title: item.sourceSessionTitle,
    completedAt: item.sourceSessionCompletedAt,
    checkout,
    ...(projectAtTop ? {} : { projectId: item.projectId, projectName: item.projectName }),
  };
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
  // A row is fitted as the item with its own Session's entry, which is never narrower than the two apart: so the
  // first row of a page fits with its dictionary, however wide the Session's title is. The entry's id is a text of
  // the row too: an imported id too wide to show is cut as the item's `sourceSessionId` is, and so is its key.
  const { budget, row } = fittedBudget({
    capacity: AGENT_ANSWER_CHARACTERS,
    frame,
    // Only the first page has a total; its widest is counted on every page, so a row has the same room on each.
    rowFrame: (framed) => frame({ ...framed, total: WIDEST_INTEGER }),
    row: ({ item, checkout }: { item: OutstandingItem; checkout: SessionSource }) => ({
      ...agentOutstandingItem(item),
      session: { id: item.sourceSessionId, ...agentOutstandingSession(item, projectAtTop, checkout) },
    }),
    form: TEXT_ROW,
  });
  const parts = (stored: OutstandingItem, checkout: SessionSource) => {
    const { session, ...item } = row({ item: stored, checkout });
    const { id, ...entry } = session;
    return { item, dictionary: { [id]: entry } };
  };
  const sources = store.sessionSources();
  // Every row of a page with its Session's source, which the page reads once.
  const partsOf = (page: readonly OutstandingItem[]) => {
    const checkouts = sources.of(page.map((stored) => stored.sourceSessionId));
    return page.map((stored) => ({ stored, ...parts(stored, checkouts.get(stored.sourceSessionId)!) }));
  };
  const result = store.walkOutstandingItems({
    ...input,
    budget: {
      ...budget,
      // A lower bound of a row: without the dictionary entry, which only a Session's first item of a page brings, and
      // cut as beside the widest source, which is known only once the page is read.
      weigh: (stored) => itemWeight(parts(stored, WIDEST_SOURCE).item),
      exact: (items) => {
        const seen = new Set<string>();
        return partsOf(items).map(({ stored, item, dictionary }) => {
          const entry = seen.has(stored.sourceSessionId) ? 0 : addedLength(dictionary);
          seen.add(stored.sourceSessionId);
          return itemWeight(item) + entry;
        });
      },
    },
  });
  if (result.outcome !== "outstanding_items") return result;
  const { outcome, project, items, completeness, total, warnings } = result;
  // The first item of each Session gives the page's entry, as `exact` counted it.
  const entries = new Map<string, ReturnType<typeof parts>["dictionary"]>();
  const shown = partsOf(items).map(({ stored, item, dictionary }) => {
    if (!entries.has(stored.sourceSessionId)) entries.set(stored.sourceSessionId, dictionary);
    return item;
  });
  const answer = {
    outcome,
    status,
    ...(projectAtTop && project ? { project } : {}),
    // Built from entries, not assigned: an imported Session may be named `__proto__`.
    sessions: Object.fromEntries([...entries.values()].flatMap((entry) => Object.entries(entry))),
    items: shown,
    completeness,
    ...(total === undefined ? {} : { total }),
    warnings,
  };
  return fitAnswer(answer, ["sessions", "items"]);
}
