<script setup lang="ts">
import type { ReportSummaryBlock, WorkSessionRecord } from "@work-intelligence/core";
import { sessionVerificationVisual } from "../../utils/status";
import UiDisclosure from "../ui/UiDisclosure.vue";
import { t } from "../../i18n";

defineProps<{
  title: string;
  hint?: string;
  blocks: readonly (ReportSummaryBlock & { ordinal?: number; edited?: boolean })[];
  sessions: ReadonlyMap<string, WorkSessionRecord>;
}>();
const emit = defineEmits<{ openSources: [sessionIds: string[], startId: string] }>();

function isInsufficient(detail: string): boolean {
  // A data marker written by the Agent, not UI copy, so it is matched untranslated.
  return detail.includes("資料不足");
}
</script>

<template>
  <section class="synthesis-block">
    <!-- A section of one block is headed by that block; its category is then only the header of the menu. -->
    <div class="synthesis-block__head">
      <h3>{{ blocks.length === 1 ? blocks[0]!.title : title }}</h3>
      <span v-if="hint" class="synthesis-block__hint">{{ hint }}</span>
      <slot v-if="blocks.length === 1" name="labels" :block="blocks[0]!" />
      <span class="synthesis-block__actions"><slot name="actions" /></span>
    </div>
    <div v-for="(block, index) in blocks" :key="block.ordinal ?? index" class="synthesis-block__item">
      <div v-if="blocks.length > 1" class="synthesis-block__title">
        <h4>{{ block.title }}</h4>
        <slot name="labels" :block="block" />
      </div>
      <slot name="block-notices" :block="block" />
      <p :class="['synthesis-block__detail', { 'is-insufficient': isInsufficient(block.detail) }]">
        {{ block.detail }}
      </p>
      <UiDisclosure
        v-if="block.sourceSessionIds.length"
        plain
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
      </UiDisclosure>
      <span v-else class="synthesis-block__no-source">{{ t("common.noSourceProvided") }}</span>
    </div>
  </section>
</template>

<style scoped>
.synthesis-block {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.synthesis-block__head,
.synthesis-block__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.synthesis-block__actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
}

.synthesis-block h3 {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}

.synthesis-block h4 {
  margin: 0;
  font-size: var(--text-md);
  font-weight: 600;
}

.synthesis-block__hint,
.synthesis-block__no-source {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.synthesis-block__item {
  display: grid;
  gap: var(--space-1);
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
  color: var(--success);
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
