<script setup lang="ts">
import { keyHints } from "../../composables/useShellKeys";
import { t, type MessageKey } from "../../i18n";

const hints: Record<(typeof keyHints.value)[number], { keys: string; label: MessageKey }> = {
  step: { keys: t("manage.keyStepKeys"), label: "layout.hintStep" },
  read: { keys: "Enter", label: "layout.hintRead" },
  back: { keys: "Esc", label: "layout.hintBack" },
  search: { keys: "/", label: "layout.hintSearch" },
  full: { keys: "F", label: "layout.hintFull" },
};
</script>

<template>
  <!-- A reminder for sighted keyboard users; each control names its own shortcut to assistive technology. -->
  <div class="shell-key-hints" aria-hidden="true" data-testid="shell-key-hints">
    <span v-for="hint in keyHints" :key="hint" :data-hint="hint">
      {{ hints[hint].keys }} {{ t(hints[hint].label) }}
    </span>
  </div>
</template>

<style scoped>
.shell-key-hints {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-4);
  flex: none;
  align-items: center;
  height: var(--shell-hints-height);
  overflow: hidden;
  padding: 0 var(--space-4);
  border-top: 1px solid var(--border-muted);
  background: var(--bg-canvas);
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
