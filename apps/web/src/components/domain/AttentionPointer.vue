<script setup lang="ts">
import { computed } from "vue";
import { useQuery } from "@pinia/colada";
import type { AttentionItem, OutstandingItem } from "@work-intelligence/core";
import { attentionDetailKey, readAttentionDetail } from "../../stores/attention-detail";
import { queryKeys } from "../../stores/query-keys";

/**
 * A row for one project's open items says what is left when there is only one, which the pointer does not carry. It is
 * read here under the key the reader uses, so opening the row asks nothing twice. Every other pointer reads nothing.
 */
const props = defineProps<{ item: AttentionItem }>();

defineSlots<{ default(props: { only: OutstandingItem | undefined }): unknown }>();

const query = useQuery({
  key: () => (isSingle() ? attentionDetailKey(props.item) : queryKeys.attention.unread),
  enabled: isSingle,
  query: ({ signal }) => readAttentionDetail(props.item, "", signal),
});
const only = computed(() => {
  const answer = isSingle() ? query.data.value : undefined;
  return answer?.kind === "outstanding" && answer.total === 1 ? answer.items[0] : undefined;
});

function isSingle(): boolean {
  return props.item.kind === "outstanding" && props.item.count === 1;
}
</script>

<template>
  <slot :only="only" />
</template>
