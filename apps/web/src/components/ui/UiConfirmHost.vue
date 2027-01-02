<script setup lang="ts">
import { computed } from "vue";
import { useConfirmState } from "../../composables/useConfirm";
import { isRepeatedClick } from "../../utils/repeated-click";
import UiButton from "./UiButton.vue";
import UiDialog from "./UiDialog.vue";
import { t } from "../../i18n";

const { pending, settle } = useConfirmState();
const open = computed(() => Boolean(pending.value));
const paragraphs = computed(() => pending.value?.message?.split("\n") ?? []);

function confirm(event: MouseEvent): void {
  if (!isRepeatedClick(event)) settle(true);
}
</script>

<template>
  <UiDialog :open="open" :title="pending?.title ?? ''" size="sm" :saving="false" stacked @close="settle(false)">
    <p v-for="paragraph in paragraphs" :key="paragraph" class="ui-confirm__message">{{ paragraph }}</p>
    <template #footer>
      <UiButton data-autofocus @click="settle(false)">{{ pending?.cancelLabel ?? t("common.cancel") }}</UiButton>
      <UiButton :variant="pending?.danger ? 'danger' : 'primary'" @click="confirm">{{
        pending?.confirmLabel ?? t("common.confirm")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.ui-confirm__message {
  color: var(--fg);
  font-size: var(--text-md);
  line-height: 1.6;
}

.ui-confirm__message + .ui-confirm__message {
  margin-top: var(--space-3);
}
</style>
