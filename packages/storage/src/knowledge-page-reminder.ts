/**
 * Whether the finalize answer reminds of the project's Knowledge pages (#659): the reminder is given exactly when the
 * startup context's list of the pages that need an update is not empty. While the kept state is behind or being built,
 * it answers as that list does.
 */
import type { KnowledgePageList } from "./knowledge-page-list.js";

export const PAGE_WAITS_HINT =
  "知識頁維護提示：這個專案有知識頁需要更新，請用 work_get_context 的 pendingRequests.knowledgePages 查看。";

export function somePageWaits(list: Pick<KnowledgePageList, "waiting">, projectId: string): boolean {
  return list.waiting(projectId, 1).items.length > 0;
}
