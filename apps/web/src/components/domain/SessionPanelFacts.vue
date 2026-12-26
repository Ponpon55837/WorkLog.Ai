<script setup lang="ts">
import { computed } from "vue";
import type { SessionDetail } from "@work-intelligence/core";
import { formatClock, formatDate, formatDayGroup, formatDuration } from "../../utils/format";
import { agentClientName } from "../../utils/agent-reads";
import { t } from "../../i18n";

/** Which project, when, how long, by whom and on which branch; `boxed` when it heads the column of sections. */
const props = defineProps<{ detail: SessionDetail; boxed?: boolean }>();

const session = computed(() => props.detail.session);
const agentLabel = computed(() =>
  [session.value.agentClient && agentClientName(session.value.agentClient), session.value.agentModel]
    .filter((part): part is string => Boolean(part))
    .join(" · "),
);
const completedText = computed(
  () => `${formatDayGroup(session.value.completedAt, new Date())} ${formatClock(session.value.completedAt)}`,
);
/** Empty without a start, and for an old record whose start is after its completion. */
const tookText = computed(() => {
  const { startedAt, completedAt } = session.value;
  return startedAt ? formatDuration(startedAt, completedAt) : "";
});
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
      <div v-if="tookText">
        <dt>{{ t("session.duration") }}</dt>
        <dd>{{ tookText }}</dd>
      </div>
      <div v-if="agentLabel">
        <dt>{{ t("session.ranBy") }}</dt>
        <dd>{{ agentLabel }}</dd>
      </div>
      <div v-if="session.gitBranch">
        <dt>{{ t("session.branch") }}</dt>
        <dd>
          <code>{{ session.gitBranch }}</code>
        </dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.session-facts {
  min-width: 0;
}

.session-facts.is-boxed {
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
}

.session-facts dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: var(--space-4);
  margin: 0;
}

.session-facts dt {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* A long branch or project name wraps; nothing here is cut off. */
.session-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.session-facts time {
  display: block;
  white-space: normal;
}
</style>
