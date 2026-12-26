<script setup lang="ts">
import { computed, ref } from "vue";
import { PhClockCounterClockwise } from "@phosphor-icons/vue";
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

/** A section's cited Sessions: the first three are listed, the rest sit behind a show-all toggle. */
const props = defineProps<{ sessionIds: readonly string[]; titles: ReadonlyMap<string, string> }>();
const emit = defineEmits<{ open: [sessionId: string] }>();

const previewLimit = 3;

const showAll = ref(false);

const shownIds = computed(() => (showAll.value ? props.sessionIds : props.sessionIds.slice(0, previewLimit)));
</script>

<template>
  <div class="page-sources">
    <ul class="page-sources__list" :aria-label="t('knowledge.sourcesCount', { count: sessionIds.length })">
      <li v-for="sessionId in shownIds" :key="sessionId">
        <UiButton
          size="sm"
          variant="invisible"
          truncate
          :icon="PhClockCounterClockwise"
          :disabled="!titles.has(sessionId)"
          :title="titles.has(sessionId) ? undefined : t('knowledge.theSourceSessionIsVoided')"
          @click="emit('open', sessionId)"
          >{{ titles.get(sessionId) ?? `Session ${sessionId.slice(0, 8)}` }}</UiButton
        >
      </li>
    </ul>
    <UiButton
      v-if="sessionIds.length > previewLimit"
      class="page-sources__toggle"
      variant="link"
      size="sm"
      :aria-expanded="showAll"
      @click="showAll = !showAll"
      >{{
        showAll
          ? t("knowledge.showFewerSources", { count: previewLimit })
          : t("knowledge.showAllSources", { count: sessionIds.length })
      }}</UiButton
    >
  </div>
</template>

<style scoped>
/* Citations read as lines under their section. */
.page-sources__list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* A citation is a footnote: small and plain, its mark level with the text above. */
.page-sources {
  margin-top: var(--space-1);
}

.page-sources__list :deep(.ui-button) {
  min-height: var(--control-height);
  margin-left: calc(-1 * var(--space-2));
  padding: 0 var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 400;
}

.page-sources__list :deep(.ui-button svg) {
  width: 16px;
  height: 16px;
}

.page-sources__list li {
  display: grid;
  grid-template-columns: minmax(0, max-content);
  justify-content: start;
}
</style>
