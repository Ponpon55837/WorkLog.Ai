<script setup lang="ts">
import { computed } from "vue";
import type { WorkEventRecord } from "@work-intelligence/core";
import { t } from "../../i18n";
import { eventCorrection } from "../../utils/event-correction";

/** What a corrected value was and what it became; renders nothing for an event that corrected none. */
const props = defineProps<{ event: WorkEventRecord }>();
/** Held by the list, which drops rows out of view. */
const open = defineModel<boolean>("open", { default: false });

const correction = computed(() => eventCorrection(props.event.details));
</script>

<template>
  <details
    v-if="correction"
    class="event-correction"
    data-testid="event-correction"
    :open="open"
    @toggle="open = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary>{{ t("session.correctionShow") }}</summary>
    <dl>
      <dt>{{ t("session.correctionPrevious") }}</dt>
      <dd>{{ correction.previous }}</dd>
      <template v-if="correction.reason">
        <dt>{{ t("session.correctionReason") }}</dt>
        <dd>{{ correction.reason }}</dd>
      </template>
      <dt>{{ t("session.correctionNext") }}</dt>
      <dd>{{ correction.next }}</dd>
    </dl>
  </details>
</template>

<style scoped>
.event-correction summary {
  color: var(--accent-fg);
  cursor: pointer;
}

.event-correction dl,
.event-correction dd {
  margin: 0;
}

.event-correction dt {
  margin-top: var(--space-2);
  color: var(--fg-muted);
}

.event-correction dd {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
