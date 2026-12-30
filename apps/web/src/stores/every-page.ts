import type { AgentReviewRequest, AgentReviewRequestStatus, PageInfo } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";

/** The most requests the server lists on a page. */
const REVIEW_PAGE = 20;

/**
 * Every item of a list the server cuts into numbered pages, for what counts or looks up over all of them. An item that
 * moves to the next page while the pages are read is kept once.
 */
export async function readEveryPage<Item extends { id: string }>(
  readPage: (page: number) => Promise<{ items: Item[]; pageInfo?: PageInfo }>,
): Promise<Item[]> {
  const items = new Map<string, Item>();
  for (let page = 1, more = true; more; page += 1) {
    const read = await readPage(page);
    for (const item of read.items) items.set(item.id, item);
    more = read.pageInfo?.hasNext ?? false;
  }
  return [...items.values()];
}

/** Every Agent review request of these statuses, newest first; of one project, or of all of them. */
export async function readAgentReviewRequests(
  statuses: readonly AgentReviewRequestStatus[],
  signal: AbortSignal,
  projectId?: string,
): Promise<AgentReviewRequest[]> {
  const { client } = useApi();
  const lists = await Promise.all(
    statuses.map((status) =>
      readEveryPage(async (page) => {
        const list = await client.listAgentReviewRequests({ projectId, status, page, pageSize: REVIEW_PAGE }, signal);
        return list.outcome === "agent_review_requests"
          ? { items: list.requests, pageInfo: list.pageInfo }
          : { items: [] };
      }),
    ),
  );
  return lists.flat().sort((left, right) => right.requestedAt.localeCompare(left.requestedAt));
}
