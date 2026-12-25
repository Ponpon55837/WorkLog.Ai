<script setup lang="ts">
import { computed } from "vue";
import type { SessionDetail } from "@work-intelligence/core";
import { formatClock, formatDate, formatDayGroup, formatDuration } from "../../utils/format";
import UiCounter from "../ui/UiCounter.vue";
import ChangedFileList from "./ChangedFileList.vue";
import { t } from "../../i18n";

/** Which project, when, how long, by whom, on which branch and what it changed. */
const props = defineProps<{ detail: SessionDetail }>();

const session = computed(() => props.detail.session);
const agentLabel = computed(() =>
  [session.value.agentClient, session.value.agentModel].filter((part): part is string => Boolean(part)).join(" · "),
);
const completedText = computed(
  () => `${formatDayGroup(session.value.completedAt, new Date())} ${formatClock(session.value.completedAt)}`,
);
</script>

<template>
  <section class="session-facts" data-testid="session-facts">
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
    <template v-if="session.changedFiles.length">
      <h3>{{ t("session.sectionChangedFiles") }} <UiCounter :count="session.changedFiles.length" /></h3>
      <ChangedFileList :session="session" :project="detail.project" />
    </template>
  </section>
</template>

<style scoped>
.session-facts {
  min-width: 0;
  padding: var(--space-4);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  font-size: var(--text-sm);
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

.session-facts h3 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-4) 0 var(--space-2);
  font-size: var(--text-sm);
}
</style>
