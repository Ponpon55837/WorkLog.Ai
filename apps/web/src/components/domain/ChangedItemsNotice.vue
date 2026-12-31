<script setup lang="ts">
import { computed } from "vue";
import type { ShownOutstandingItem } from "@work-intelligence/core";
import UiFlash from "../ui/UiFlash.vue";
import { formatCount } from "../../utils/format";
import { outstandingItemStatusLabels } from "../../utils/labels";
import { t } from "../../i18n";

/** Which open items a write left alone because somebody changed them after they were shown, as they are now. */
const props = defineProps<{ items: ShownOutstandingItem[] }>();
const emit = defineEmits<{ dismiss: [] }>();

const NAMED_ITEMS = 5;

const more = computed(() => props.items.length - NAMED_ITEMS);
</script>

<template>
  <UiFlash
    v-if="items.length > 0"
    tone="attention"
    :title="t('outstanding.changedSinceShown', { count: formatCount(items.length) })"
    dismissible
    data-testid="outstanding-items-changed"
    @dismiss="emit('dismiss')"
  >
    <ul class="changed-items">
      <li v-for="item in items.slice(0, NAMED_ITEMS)" :key="item.id">
        {{ t("outstanding.changedItem", { text: item.text, status: outstandingItemStatusLabels[item.status] }) }}
      </li>
      <li v-if="more > 0">{{ t("outstanding.changedMore", { count: formatCount(more) }) }}</li>
    </ul>
  </UiFlash>
</template>

<style scoped>
.changed-items {
  margin: 0;
  padding-inline-start: var(--space-4);
  overflow-wrap: anywhere;
}
</style>
