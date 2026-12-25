<script setup lang="ts">
import { computed } from "vue";
import type { SessionDetail } from "@work-intelligence/core";
import { formatClock, formatDate, formatDayGroup, formatDuration } from "../../utils/format";
import { t } from "../../i18n";

/** Which project, when, how long, by whom and on which branch; `boxed` when it heads the column of sections. */
const props = defineProps<{ detail: SessionDetail; boxed?: boolean }>();

const session = computed(() => props.detail.session);
const agentLabel = computed(() =>
  [session.value.agentClient, session.value.agentModel].filter((part): part is string => Boolean(part)).join(" · "),
);
const completedText = computed(
  () => `${formatDayGroup(session.value.completedAt, new Date())} ${formatClock(session.value.completedAt)}`,
);
</script>

<template>
  <section :class="['session-facts', { 'is-boxed': boxed }]" data-testid="session-facts">
    <dl>
      <div>
        <dt>{{ t("common.project") }}</dt>
        <dd>{{ detail.project.name }}</dd>
      </div>
      <div>
        <dt>{{ t("session.completedShort") }}</dt>
        <dd>
          <time :datetime="session.completedAt" :title="formatDate(session.completedAt)">{{ completedText }}</time>
        </dd>
      </div>
      <div v-if="session.startedAt">
        <dt>{{ t("session.duration") }}</dt>
        <dd>{{ formatDuration(session.startedAt, session.completedAt) }}</dd>
      </div>
      <div>
        <dt>{{ t("session.ranBy") }}</dt>
        <dd>{{ agentLabel || t("common.notReported") }}</dd>
      </div>
      <div v-if="session.gitBranch">
        <dt>{{ t("session.branch") }}</dt>
        <dd class="mono">{{ session.gitBranch }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.session-facts {
  min-width: 0;
  font-size: var(--text-sm);
}

.session-facts.is-boxed {
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
}

.session-facts dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: var(--space-3) var(--space-4);
  margin: 0;
}

.session-facts dt {
  color: var(--fg-muted);
}

/* A long branch or project name wraps; nothing here is cut off. */
.session-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.session-facts time {
  white-space: normal;
}
</style>
