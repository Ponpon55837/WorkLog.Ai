<script setup lang="ts">
import type { KnowledgeRecord } from "@work-intelligence/core";
import { useSessionBrief } from "../../composables/useSessionBrief";
import { formatDate, formatDayTime } from "../../utils/format";
import { t } from "../../i18n";

/** One of the rules that hold beside each other: all of what it says, the work it came from and when it changed. */
const props = defineProps<{ rule: KnowledgeRecord }>();

defineSlots<{ actions?(): unknown }>();

const source = useSessionBrief(() => props.rule.sessionId ?? "");
</script>

<template>
  <article class="fork-rule" data-testid="knowledge-fork-rule">
    <h4 class="fork-rule__title">{{ rule.title }}</h4>
    <p class="fork-rule__body">{{ rule.body }}</p>
    <dl class="fork-rule__facts">
      <dt>{{ t("knowledge.sourceWork") }}</dt>
      <dd>
        <RouterLink
          v-if="rule.sessionId"
          :to="{ name: 'sessions', query: { project: rule.projectId, session: rule.sessionId } }"
          >{{
            source.session.value?.title ??
            t(source.failed.value ? "knowledge.sourceWorkUnavailable" : "attention.loadingShort")
          }}</RouterLink
        >
        <template v-else>{{ t("knowledge.fork.noSource") }}</template>
      </dd>
      <dt>{{ t("knowledge.updatedLabel") }}</dt>
      <dd>
        <time :datetime="rule.updatedAt" :title="formatDate(rule.updatedAt)">{{ formatDayTime(rule.updatedAt) }}</time>
      </dd>
    </dl>
    <div v-if="$slots.actions" class="fork-rule__actions"><slot name="actions" /></div>
  </article>
</template>

<style scoped>
.fork-rule {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-6);
  border-radius: var(--radius-outer);
  background: var(--bg-muted);
  overflow-wrap: anywhere;
}

.fork-rule__title,
.fork-rule__body,
.fork-rule__facts,
.fork-rule__facts dd {
  margin: 0;
}

.fork-rule__title {
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.fork-rule__body {
  font-size: var(--text-lg);
  line-height: 1.8;
  white-space: pre-wrap;
}

.fork-rule__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--space-1) var(--space-3);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.fork-rule__facts dt {
  color: var(--fg-muted);
}

.fork-rule__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

@container workbench-reader (max-width: 520px) {
  .fork-rule {
    padding: var(--space-4);
  }
}
</style>
