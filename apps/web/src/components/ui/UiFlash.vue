<script setup lang="ts">
import { computed } from "vue";
import { PhWarningCircle, PhCheckCircle, PhInfo, PhWarning, PhX } from "@phosphor-icons/vue";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    tone?: "accent" | "success" | "attention" | "danger";
    title?: string;
    dismissible?: boolean;
  }>(),
  { tone: "accent" },
);

const emit = defineEmits<{ dismiss: [] }>();
const icon = computed(
  () => ({ accent: PhInfo, success: PhCheckCircle, attention: PhWarning, danger: PhWarningCircle })[props.tone],
);
</script>

<template>
  <div :class="['ui-flash', `ui-flash--${tone}`]" :role="tone === 'danger' ? 'alert' : 'status'">
    <component :is="icon" :size="18" class="ui-flash__icon" aria-hidden="true" />
    <div class="ui-flash__content">
      <div class="ui-flash__body">
        <strong v-if="title">{{ title }}</strong>
        <slot />
      </div>
      <div v-if="$slots.actions" class="ui-flash__actions"><slot name="actions" /></div>
    </div>
    <button
      v-if="dismissible"
      type="button"
      class="ui-flash__close"
      :aria-label="t('ui.dismiss')"
      @click="emit('dismiss')"
    >
      <PhX :size="18" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.ui-flash {
  animation: wi-fade-up var(--duration-base) var(--ease-out);
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border: 1px solid;
  border-radius: var(--radius);
  color: var(--fg);
  font-size: var(--text-md);
}

.ui-flash--accent {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.ui-flash--success {
  border-color: var(--success-border);
  background: var(--success-soft);
}
.ui-flash--attention {
  border-color: var(--attention-border);
  background: var(--attention-soft);
}
.ui-flash--danger {
  border-color: var(--danger-border);
  background: var(--danger-soft);
}

.ui-flash--accent .ui-flash__icon {
  color: var(--accent);
}
.ui-flash--success .ui-flash__icon {
  color: var(--success);
}
.ui-flash--attention .ui-flash__icon {
  color: var(--attention);
}
.ui-flash--danger .ui-flash__icon {
  color: var(--danger);
}

.ui-flash__icon {
  flex: none;
  margin-top: 3px;
}

.ui-flash__content {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
  min-width: 0;
}

/* Buttons that leave the words less than this go to a line of their own. */
.ui-flash__body {
  display: grid;
  flex: 1 1 10rem;
  /* As wide as the notice, never as its longest line asks. */
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ui-flash__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.ui-flash__close {
  display: inline-flex;
  padding: 2px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
}

.ui-flash__close:hover {
  color: var(--fg);
}
</style>
