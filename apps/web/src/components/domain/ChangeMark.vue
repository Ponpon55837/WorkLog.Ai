<script setup lang="ts">
import type { ChangedFileChangeStatus } from "@work-intelligence/core";
import { changedFileChangeStatusLabels } from "../../utils/labels";
import { t } from "../../i18n";

/** What was done to a file, by Git's letter; a dot when nothing was said. */
defineProps<{ status?: ChangedFileChangeStatus }>();

const statusLetter: Record<ChangedFileChangeStatus, string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };
</script>

<template>
  <span
    :class="['change-mark', status && `is-${status}`]"
    :title="status ? changedFileChangeStatusLabels[status] : t('session.changeTypeNotProvided')"
    ><span aria-hidden="true">{{ status ? statusLetter[status] : "·" }}</span
    ><span class="sr-only">{{
      status ? changedFileChangeStatusLabels[status] : t("session.changeTypeNotProvided")
    }}</span></span
  >
</template>

<style scoped>
.change-mark {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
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
