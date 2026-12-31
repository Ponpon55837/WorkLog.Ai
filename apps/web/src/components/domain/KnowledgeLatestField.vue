<script setup lang="ts">
import KnowledgePageLatestValue from "./KnowledgePageLatestValue.vue";
import { t } from "../../i18n";

/** What the latest version says in one field of the Knowledge editor, until the writer of the draft chose. */
defineProps<{ latest?: string; mono?: boolean }>();
const emit = defineEmits<{ keep: []; use: [] }>();
</script>

<template>
  <KnowledgePageLatestValue
    v-if="latest !== undefined"
    :title="t('knowledge.latestVersion')"
    :value="latest"
    :mono="mono"
    :keep-label="t('knowledge.keepMine')"
    :use-label="t('knowledge.useLatest')"
    @keep="emit('keep')"
    @use="emit('use')"
  />
</template>
