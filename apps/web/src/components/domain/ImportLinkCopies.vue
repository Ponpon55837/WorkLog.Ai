<script setup lang="ts">
import { computed } from "vue";
import { PhArrowDown, PhArrowsVertical } from "@phosphor-icons/vue";
import type { ImportLinkCopy, ImportLinkEnd, ImportSide } from "@work-intelligence/core";
import { formatDate } from "../../utils/format";
import { linkCopiesShown } from "../../utils/import-difference-names";
import UiLabel from "../ui/UiLabel.vue";
import ImportCopyPair from "./ImportCopyPair.vue";
import { t } from "../../i18n";

/** Both copies of one link as cards: its two ends, what joins them, and when the copy was changed. */
const props = defineProps<{
  link: Record<ImportSide, ImportLinkCopy>;
  side: ImportSide | "undecided";
  /** When each copy was changed, as the page words it. */
  times: Record<ImportSide, string>;
  /** Each copy as one sentence. */
  names: Record<ImportSide, string>;
}>();

const shown = computed(() => linkCopiesShown(props.link));

function endFacts({ time, shortId }: ImportLinkEnd): string {
  return [time ? formatDate(time) : t("importDifferences.timeUnknown"), shortId].filter(Boolean).join(" · ");
}
</script>

<template>
  <ImportCopyPair v-slot="{ copy }" :side="side" :names="names">
    <div class="import-link">
      <template v-for="end in ['from', 'to'] as const" :key="end">
        <div v-if="end === 'to'" class="import-link__joins">
          <UiLabel
            :tone="shown.differs.relation ? 'attention' : 'neutral'"
            :icon="shown.copies[copy].relation === 'continues' ? PhArrowDown : PhArrowsVertical"
            >{{ t(`labels.${shown.copies[copy].relation}`) }}</UiLabel
          >
          <UiLabel v-if="shown.copies[copy].removed" :tone="shown.differs.removed ? 'attention' : 'neutral'">{{
            t("importDifferences.linkRemoved")
          }}</UiLabel>
        </div>
        <div class="import-link__end">
          <span class="import-link__title">{{ shown.copies[copy][end].title }}</span>
          <component :is="shown.differs.ends ? 'mark' : 'span'" class="import-link__facts">{{
            endFacts(shown.copies[copy][end])
          }}</component>
        </div>
      </template>
      <span class="import-link__changed">{{ times[copy] }}</span>
    </div>
  </ImportCopyPair>
</template>

<style scoped>
.import-link {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.import-link__joins {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.import-link__end {
  display: grid;
  justify-items: start;
  gap: 2px;
}

.import-link__title {
  font-weight: 500;
  overflow-wrap: anywhere;
}

.import-link__facts {
  font-size: var(--text-sm);
}

span.import-link__facts,
.import-link__changed {
  color: var(--fg-muted);
}

.import-link__changed {
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}
</style>
