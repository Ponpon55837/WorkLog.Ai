<script setup lang="ts">
import type { ReportSummaryBlock, WorkSessionRecord } from "@work-intelligence/core";
import { sessionVerificationVisual } from "../../utils/status";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { t } from "../../i18n";

defineProps<{
  title: string;
  blocks: readonly (ReportSummaryBlock & { ordinal?: number; edited?: boolean })[];
  sessions: ReadonlyMap<string, WorkSessionRecord>;
  /** Said under the title where there are no blocks. */
  note?: string;
}>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId: string] }>();

function isInsufficient(detail: string): boolean {
  // A data marker written by the Agent, not UI copy, so it is matched untranslated.
  return detail.includes("資料不足");
}
</script>

<template>
  <section class="synthesis-block">
    <slot name="lead" />
    <!-- Each block is headed by what the Agent called it; the category is only the name of the menu, and stands in
         where a block has no heading of its own. -->
    <template v-if="blocks.length">
      <div v-for="(block, index) in blocks" :key="block.ordinal ?? index" class="synthesis-block__item">
        <div class="synthesis-block__head">
          <h3>{{ block.title || title }}</h3>
          <slot name="labels" :block="block" />
          <span v-if="index === 0" class="synthesis-block__actions"><slot name="actions" /></span>
        </div>
        <slot name="state" :block="block" />
        <slot name="block-notices" :block="block" />
        <p :class="['synthesis-block__detail', { 'is-insufficient': isInsufficient(block.detail) }]">
          {{ block.detail }}
        </p>
        <slot name="after-detail" :block="block" />
        <UiDisclosure
          v-if="block.sourceSessionIds.length"
          flat
          class="synthesis-block__sources"
          :title="t('reports.sourceWork')"
          :count="block.sourceSessionIds.length"
        >
          <ul>
            <li v-for="id in block.sourceSessionIds" :key="id">
              <button type="button" @click="emit('openSources', block.sourceSessionIds, id)">
                <span class="synthesis-block__icon">
                  <component
                    :is="sessionVerificationVisual(sessions.get(id)!).icon"
                    v-if="sessions.has(id)"
                    :size="16"
                    :class="`tone-${sessionVerificationVisual(sessions.get(id)!).tone}`"
                    role="img"
                    :aria-label="sessionVerificationVisual(sessions.get(id)!).label"
                  />
                </span>
                <span>{{ sessions.get(id)?.title ?? t("reports.unlistedWork", { id: id.slice(0, 8) }) }}</span>
              </button>
            </li>
          </ul>
          <slot name="trace" :block="block" />
        </UiDisclosure>
        <span v-else class="synthesis-block__no-source">{{ t("common.noSourceProvided") }}</span>
      </div>
    </template>
    <div v-else class="synthesis-block__item">
      <div class="synthesis-block__head">
        <h3>{{ title }}</h3>
        <span class="synthesis-block__actions"><slot name="actions" /></span>
      </div>
      <p class="synthesis-block__no-source">{{ note }}</p>
    </div>
  </section>
</template>

<style scoped>
/* Where a block came from is a footnote to it, not a heading of its own. */
.synthesis-block__sources :deep(> summary) {
  min-height: var(--control-height);
}

.synthesis-block__sources :deep(.ui-disclosure__title) {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 400;
}

.synthesis-block__sources :deep(> summary svg) {
  width: 16px;
  height: 16px;
}

.synthesis-block {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.synthesis-block__head {
  display: flex;
  align-items: flex-start;
  min-height: var(--control-height);
  flex-wrap: wrap;
  gap: var(--space-2);
}

.synthesis-block__actions {
  --control-height-sm: var(--control-height);

  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
}

.synthesis-block h3 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.synthesis-block__no-source {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.synthesis-block__item {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}

.synthesis-block__detail {
  margin: 0;
  font-size: var(--text-lg);
  line-height: 1.8;
  white-space: pre-line;
}

.synthesis-block__detail.is-insufficient {
  color: var(--attention);
}

/* The sources are a footnote of the text above: small, muted and close to it. */
.synthesis-block__sources :deep(summary) {
  padding-block: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.synthesis-block__sources :deep(.ui-disclosure__title) {
  font-weight: 400;
}

.synthesis-block__sources ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.synthesis-block__sources button {
  display: flex;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-1) 0;
  border: 0;
  background: none;
  color: var(--fg);
  font-size: var(--text-sm);
  text-align: left;
}

.synthesis-block__sources button:hover {
  color: var(--accent);
}

.synthesis-block__icon {
  display: inline-flex;
  flex: none;
  justify-content: center;
  width: 16px;
  padding-top: 2px;
}

.tone-success {
  color: var(--fg);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-neutral {
  color: var(--fg-muted);
}
</style>
