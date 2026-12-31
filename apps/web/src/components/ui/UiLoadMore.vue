<script setup lang="ts">
import { computed } from "vue";
import UiButton from "./UiButton.vue";
import { t } from "../../i18n";
import { formatCount } from "../../utils/format";

/** The foot of a list that grows: how many of all it shows, and the next rows. `name` starts its test ids. */
const props = defineProps<{
  name: string;
  shown: number;
  /** Unset while it is still being counted: more rows can be asked for without it. Null when nothing counts the list. */
  total?: number | null;
  hasMore: boolean;
  loading: boolean;
}>();
const emit = defineEmits<{ more: [] }>();

const progress = computed(() => {
  const shown = formatCount(props.shown);
  if (props.total === null) return t("ui.shownOfMore", { shown });
  return props.total === undefined
    ? t("ui.shownOfUncounted", { shown })
    : t("attention.shownOf", { shown, count: formatCount(props.total) });
});
</script>

<template>
  <div class="ui-load-more">
    <span role="status" :data-testid="`${name}-shown`">{{ progress }}</span>
    <UiButton v-if="hasMore" size="sm" :data-testid="`${name}-more`" :loading="loading" @click="emit('more')">{{
      t("attention.loadMore")
    }}</UiButton>
  </div>
</template>

<style scoped>
.ui-load-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
