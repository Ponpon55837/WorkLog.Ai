<script setup lang="ts">
import { computed } from "vue";
import { PhWarning } from "@phosphor-icons/vue";
import { knowledgePageLimits } from "@work-intelligence/core";
import { formatCount } from "../../utils/format";
import UiFlash from "../ui/UiFlash.vue";
import { t } from "../../i18n";

/** `brief` is the reader's one line about a page that is filling up; the editor says what to do about it. */
const props = defineProps<{ sections: ReadonlyArray<{ heading: string; content: string }>; brief?: boolean }>();

const limits = computed(() => knowledgePageLimits(props.sections));
const suggestion = computed(() => limits.value.splitSuggestion);
const isOver = computed(() => {
  const { size } = limits.value;
  return size.sectionCount > size.maxSections || size.contentChars > size.maxContentChars;
});
const usage = computed(() => {
  const { size } = limits.value;
  return t("knowledge.pageLimitUsage", {
    chars: formatCount(size.contentChars),
    maxChars: formatCount(size.maxContentChars),
    count: formatCount(size.sectionCount),
    max: formatCount(size.maxSections),
  });
});
/** The fuller of the two limits, as the reader's line says it. */
const nearLine = computed(() => {
  const { size } = limits.value;
  const chars = size.contentChars / size.maxContentChars;
  const sections = size.sectionCount / size.maxSections;
  return chars >= sections
    ? t("knowledge.pageLimitCharsNear", { percent: Math.floor(chars * 100) })
    : t("knowledge.pageLimitSectionsNear", { percent: Math.floor(sections * 100) });
});
const advice = computed(() => {
  const headings = (suggestion.value?.headings ?? []).filter((heading) => heading.trim() !== "");
  if (headings.length === 0) return t("knowledge.pageLimitMoveLargest");
  const quoted = headings.map((heading) => t("knowledge.pageLimitHeading", { heading }));
  return t("knowledge.pageLimitMoveSections", { headings: quoted.join(t("common.listSeparator")) });
});
</script>

<template>
  <p v-if="brief && suggestion && !isOver" class="page-limit__line" data-testid="knowledge-page-limit">
    <PhWarning :size="18" aria-hidden="true" />{{ nearLine }}
  </p>
  <UiFlash
    v-else-if="suggestion || isOver"
    :tone="isOver ? 'danger' : 'attention'"
    :title="isOver ? t('knowledge.pageLimitOverTitle') : t('knowledge.pageLimitNearTitle')"
    data-testid="knowledge-page-limit"
  >
    <span class="page-limit__usage">{{ usage }}</span>
    <span>{{ advice }} {{ t("knowledge.pageLimitCustomPageHint") }}</span>
    <span v-if="isOver">{{ t("knowledge.pageLimitOverSave") }}</span>
  </UiFlash>
</template>

<style scoped>
.page-limit__line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
}

.page-limit__line svg {
  flex: none;
  color: var(--attention);
}

.page-limit__usage {
  font-variant-numeric: tabular-nums;
}
</style>
