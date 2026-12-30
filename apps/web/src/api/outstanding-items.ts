import type {
  BatchUpdateOutstandingItemStatusInput,
  BatchUpdateOutstandingItemStatusResult,
  ListOutstandingItemIdsInput,
  OutstandingItemIdsResult,
  OutstandingItemListQueryResult,
  UpdateOutstandingItemStatusInput,
  UpdateOutstandingItemStatusResult,
} from "@work-intelligence/core";
import type { OutstandingItemsRequest } from "./types";
import { appendQuery, type ApiTransport } from "./transport";
import { viewerTimeZone } from "../utils/time-zone";

export interface OutstandingItemsApi {
  batchUpdateOutstandingItemStatus(
    input: BatchUpdateOutstandingItemStatusInput,
    signal?: AbortSignal,
  ): Promise<BatchUpdateOutstandingItemStatusResult>;
  listOutstandingItemIds(input: ListOutstandingItemIdsInput, signal?: AbortSignal): Promise<OutstandingItemIdsResult>;
  listOutstandingItems(
    options?: OutstandingItemsRequest,
    signal?: AbortSignal,
  ): Promise<OutstandingItemListQueryResult>;
  updateOutstandingItemStatus(
    input: UpdateOutstandingItemStatusInput,
    signal?: AbortSignal,
  ): Promise<UpdateOutstandingItemStatusResult>;
}

export function createOutstandingItemsApi(client: ApiTransport): OutstandingItemsApi {
  return {
    listOutstandingItems(options: OutstandingItemsRequest = {}, signal?: AbortSignal) {
      return client.request<OutstandingItemListQueryResult>(
        appendQuery("/api/outstanding-items", {
          projectId: options.projectId,
          status: options.status,
          closedBy: options.closedBy?.join(","),
          q: options.q,
          page: options.page,
          pageSize: options.pageSize === "all" ? 0 : options.pageSize,
          from: options.from,
          to: options.to,
          timeZone: options.from || options.to ? viewerTimeZone() : undefined,
        }),
        { signal },
      );
    },

    listOutstandingItemIds(input: ListOutstandingItemIdsInput, signal?: AbortSignal) {
      return client.request<OutstandingItemIdsResult>(
        appendQuery("/api/outstanding-items/ids", {
          projectId: input.projectId,
          status: input.status,
          closedBy: input.closedBy?.join(","),
          q: input.q,
          from: input.from,
          to: input.to,
          timeZone: input.from || input.to ? viewerTimeZone() : undefined,
          cursor: input.cursor,
          limit: input.limit,
        }),
        { signal },
      );
    },

    batchUpdateOutstandingItemStatus(input: BatchUpdateOutstandingItemStatusInput, signal?: AbortSignal) {
      return client.write<BatchUpdateOutstandingItemStatusResult>(
        "/api/outstanding-items/batch",
        "PATCH",
        input,
        signal,
      );
    },

    updateOutstandingItemStatus(input: UpdateOutstandingItemStatusInput, signal?: AbortSignal) {
      const { itemId, status } = input;
      return client.write<UpdateOutstandingItemStatusResult>(
        `/api/outstanding-items/${encodeURIComponent(itemId)}`,
        "PATCH",
        { status },
        signal,
      );
    },
  };
}
