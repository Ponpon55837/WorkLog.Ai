<script setup lang="ts">
import type { IconComponent, Tone } from "../ui/types";
import { formatDayTime, formatShortDate } from "../../utils/format";
import UiBoxRow from "../ui/UiBoxRow.vue";

/** A record of a list beside its reader, one line each: its state, its text, what goes with it and its day. */
defineProps<{
  icon?: IconComponent;
  iconLabel: string;
  /** Colours the icon; most states are plain. */
  tone?: Tone;
  title: string;
  meta: string;
  at: string;
  selected: boolean;
}>();
const emit = defineEmits<{ select: [] }>();
</script>

<template>
  <!-- The whole text is in the reader and on hover. -->
  <UiBoxRow class="dated-row" clickable :selected="selected" @select="emit('select')">
    <template #leading>
      <slot name="leading">
        <span :class="['dated-row__state', tone && `is-${tone}`]" role="img" :aria-label="iconLabel">
          <component :is="icon" v-if="icon" :size="18" aria-hidden="true" />
        </span>
      </slot>
    </template>
    <template #title
      ><span :title="title">{{ title }}</span></template
    >
    <template #labels><slot name="labels" /></template>
    <template #meta>
      <span class="dated-row__meta" :title="meta">{{ meta }}</span>
    </template>
    <template #trailing>
      <time class="dated-row__date" :datetime="at" :title="formatDayTime(at)">{{ formatShortDate(at) }}</time>
    </template>
  </UiBoxRow>
</template>

<style scoped>
.dated-row {
  align-items: center;
  padding-block: var(--space-2);
}

/* A checkbox in place of the state sits above the row's stretched link. */
.dated-row :deep(.ui-box-row__leading) {
  position: relative;
  z-index: 1;
  padding-top: 0;
}

.dated-row :deep(.ui-box-row__link) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dated-row :deep(.ui-box-row__link span) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dated-row__state {
  display: inline-flex;
  color: var(--fg-muted);
}

.dated-row__state.is-attention {
  color: var(--attention);
}

.dated-row__state.is-success {
  color: var(--success);
}

.dated-row__meta {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dated-row__date {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
</style>
