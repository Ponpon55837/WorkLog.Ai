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
import { datesTimeZone } from "../utils/time-zone";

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
      const { closedBy, pageSize, ...query } = options;
      return client.request<OutstandingItemListQueryResult>(
        appendQuery("/api/outstanding-items", {
          ...query,
          closedBy: closedBy?.join(","),
          pageSize: pageSize === "all" ? 0 : pageSize,
          timeZone: datesTimeZone(query),
        }),
        { signal },
      );
    },

    listOutstandingItemIds(input: ListOutstandingItemIdsInput, signal?: AbortSignal) {
      const { closedBy, ...query } = input;
      return client.request<OutstandingItemIdsResult>(
        appendQuery("/api/outstanding-items/ids", {
          ...query,
          closedBy: closedBy?.join(","),
          timeZone: datesTimeZone(query),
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
      const { itemId, ...body } = input;
      return client.write<UpdateOutstandingItemStatusResult>(
        `/api/outstanding-items/${encodeURIComponent(itemId)}`,
        "PATCH",
        body,
        signal,
      );
    },
  };
}
