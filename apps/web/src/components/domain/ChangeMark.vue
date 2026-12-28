<script setup lang="ts">
import { computed } from "vue";
import type { ChangedFileChangeStatus } from "@work-intelligence/core";
import { changedFileChangeStatusLabels } from "../../utils/labels";
import { t } from "../../i18n";

/** What was done to a file, by Git's letter; a dot when nothing was said. */
const props = defineProps<{ status?: ChangedFileChangeStatus }>();

const statusLetter: Record<ChangedFileChangeStatus, string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** A status this version does not know reads as one that was not given. */
const known = computed(() => (props.status && Object.hasOwn(statusLetter, props.status) ? props.status : undefined));
</script>

<template>
  <span
    :class="['change-mark', known && `is-${status}`]"
    :title="known ? changedFileChangeStatusLabels[known] : t('session.changeTypeNotProvided')"
    ><span aria-hidden="true">{{ known ? statusLetter[known] : "·" }}</span
    ><span class="sr-only">{{
      known ? changedFileChangeStatusLabels[known] : t("session.changeTypeNotProvided")
    }}</span></span
  >
</template>

<style scoped>
.change-mark {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  color: var(--fg-muted);
  font: 600 var(--text-sm) / 1 var(--font-mono);
  vertical-align: middle;
}

.change-mark.is-added {
  border-color: var(--success);
  color: var(--success);
}
.change-mark.is-modified {
  border-color: var(--attention);
  color: var(--attention);
}
.change-mark.is-deleted {
  border-color: var(--danger);
  color: var(--danger);
}
.change-mark.is-renamed {
  border-color: var(--done);
  color: var(--done);
}
</style>
