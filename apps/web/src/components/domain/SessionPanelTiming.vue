<script setup lang="ts">
import { computed } from "vue";
import type { SessionDetail } from "@work-intelligence/core";
import { formatDate, formatRelative, wasUpdatedAfterFinalize } from "../../utils/format";
import { executionStatusVisual } from "../../utils/status";
import UiDisclosure from "../ui/UiDisclosure.vue";
import StatusLabel from "./StatusLabel.vue";
import { t } from "../../i18n";

/** Where and between which times a Session ran. */
const props = defineProps<{ detail: SessionDetail }>();

const session = computed(() => props.detail.session);
const updatedText = computed(() =>
  t("session.dateWithRelative", {
    value: formatDate(session.value.updatedAt),
    value2: formatRelative(session.value.updatedAt),
  }),
);
</script>

<template>
  <UiDisclosure flat heading :title="t('session.sectionTiming')" data-testid="session-timing">
    <dl class="session-timing">
      <dt>{{ t("session.folder") }}</dt>
      <dd class="mono">{{ detail.project.rootPath }}</dd>
      <dt>{{ t("session.started") }}</dt>
      <dd>
        <time v-if="session.startedAt" :datetime="session.startedAt">{{ formatDate(session.startedAt) }}</time>
        <template v-else>{{ t("common.notReported") }}</template>
      </dd>
      <dt>{{ t("common.completed") }}</dt>
      <dd>
        <time :datetime="session.completedAt">{{ formatDate(session.completedAt) }}</time>
      </dd>
      <dt>{{ t("session.lastUpdated") }}</dt>
      <dd>
        <time v-if="wasUpdatedAfterFinalize(session)" :datetime="session.updatedAt">{{ updatedText }}</time>
        <template v-else>{{ t("session.notModifiedAfterCompletion") }}</template>
      </dd>
      <dt>{{ t("session.executionStatus") }}</dt>
      <dd><StatusLabel :status="executionStatusVisual" /></dd>
      <dt>{{ t("session.recordId") }}</dt>
      <dd class="mono">{{ session.id }}</dd>
    </dl>
  </UiDisclosure>
</template>

<style scoped>
.session-timing {
  display: grid;
  grid-template-columns: minmax(88px, max-content) minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  margin: 0;
  font-size: var(--text-sm);
}

.session-timing dt {
  color: var(--fg-muted);
}

.session-timing dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.session-timing time {
  white-space: normal;
}
</style>
