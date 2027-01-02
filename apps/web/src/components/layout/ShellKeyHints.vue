<script setup lang="ts">
import { computed } from "vue";
import { keyHints } from "../../composables/useShellKeys";
import { t } from "../../i18n";

const hints = computed<Record<(typeof keyHints.value)[number], string>>(() => ({
  step: `${t("manage.keyStepKeys")} ${t("layout.hintStep")}`,
  read: `Enter ${t("layout.hintRead")}`,
  back: `Esc ${t("layout.hintBack")}`,
  search: `/ ${t("layout.hintSearch")}`,
  full: `F ${t("layout.hintFull")}`,
}));
</script>

<template>
  <!-- A reminder for sighted keyboard users; each control names its own shortcut to assistive technology. -->
  <div class="shell-key-hints" aria-hidden="true" data-testid="shell-key-hints">
    <span v-for="hint in keyHints" :key="hint" :data-hint="hint">
      {{ hints[hint] }}
    </span>
  </div>
</template>

<style scoped>
.shell-key-hints {
  display: flex;
  justify-content: flex-end;
  gap: 1em;
  flex: none;
  align-items: center;
  height: var(--shell-hints-height);
  overflow: hidden;
  padding: 0 var(--space-4);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
}

@media (max-width: 767px), (hover: none) and (pointer: coarse) {
  .shell-key-hints {
    display: none;
  }
}
</style>
