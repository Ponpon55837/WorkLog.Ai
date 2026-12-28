<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { iconProps, type IconComponent } from "./types";
import UiSpinner from "./UiSpinner.vue";

const props = withDefaults(
  defineProps<{
    variant?: "default" | "primary" | "invisible" | "danger" | "link";
    size?: "lg" | "md" | "sm";
    icon?: IconComponent;
    trailingIcon?: IconComponent;
    loading?: boolean;
    disabled?: boolean;
    /** Shown as the tooltip and description while the button is disabled, so a greyed button says why. */
    disabledReason?: string;
    type?: "button" | "submit";
    to?: RouteLocationRaw;
    iconOnly?: boolean;
    label?: string;
    truncate?: boolean;
  }>(),
  {
    variant: "default",
    size: "md",
    type: "button",
  },
);

const isDisabled = computed(() => Boolean(props.disabled) && !props.loading);
const classes = computed(() => [
  "ui-button",
  `ui-button--${props.variant}`,
  `ui-button--${props.size}`,
  {
    "ui-button--icon-only": props.iconOnly,
    "ui-button--truncate": props.truncate,
    "ui-button--disabled": isDisabled.value,
    "ui-button--loading": props.loading,
  },
]);
const tooltip = computed(() => (isDisabled.value && props.disabledReason ? props.disabledReason : undefined));

/**
 * A loading button keeps the focus, which `disabled` would drop, so its presses are refused here. Not as a capture
 * listener: this one merges with the caller's `@click` and runs first, while Vue skips a second listener's event
 * when the clock has not moved since it was attached.
 */
function refuseWhileLoading(event: MouseEvent): void {
  if (!props.loading) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}
</script>

<template>
  <RouterLink v-if="to" :to="to" :class="classes" :title="iconOnly ? label : undefined">
    <component :is="icon" v-if="icon" v-bind="iconProps" aria-hidden="true" />
    <span :class="{ 'sr-only': iconOnly }"
      ><slot>{{ label }}</slot></span
    >
    <component :is="trailingIcon" v-if="trailingIcon" v-bind="iconProps" aria-hidden="true" />
  </RouterLink>
  <button
    v-else
    :type="type"
    :class="classes"
    :disabled="disabled && !loading"
    :aria-disabled="loading || undefined"
    :aria-busy="loading || undefined"
    :aria-description="tooltip"
    :title="tooltip ?? (iconOnly ? label : undefined)"
    @click="refuseWhileLoading"
  >
    <UiSpinner v-if="loading" :size="14" />
    <component :is="icon" v-else-if="icon" v-bind="iconProps" aria-hidden="true" />
    <span :class="{ 'sr-only': iconOnly }"
      ><slot>{{ label }}</slot></span
    >
    <component :is="trailingIcon" v-if="trailingIcon" v-bind="iconProps" aria-hidden="true" />
  </button>
</template>

<style scoped>
.ui-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  height: var(--control-height);
  padding: 0 var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  transition:
    background-color var(--duration-instant) ease-out,
    border-color var(--duration-instant) ease-out,
    color var(--duration-instant) ease-out,
    transform var(--duration-instant) var(--ease-out);
}

/* A short press feedback; hover only changes color. */
.ui-button:active:not(:disabled) {
  transform: scale(0.98);
}

.ui-button:hover:not(:disabled) {
  background: var(--bg-muted);
  border-color: var(--border-strong);
  text-decoration: none;
}

.ui-button:disabled,
.ui-button[aria-disabled="true"] {
  cursor: not-allowed;
}

.ui-button--loading {
  opacity: 0.6;
}

.ui-button.ui-button--disabled {
  border-color: var(--border-muted);
  background: var(--bg-muted);
  color: var(--fg-muted);
}

.ui-button.ui-button--disabled :deep(svg) {
  color: var(--fg-muted);
}

.ui-button.ui-button--disabled.ui-button--invisible,
.ui-button.ui-button--disabled.ui-button--link {
  border-color: transparent;
  background: transparent;
  color: var(--fg-disabled);
}

.ui-button :deep(svg) {
  color: var(--fg-muted);
}

.ui-button.ui-button--disabled.ui-button--invisible :deep(svg),
.ui-button.ui-button--disabled.ui-button--link :deep(svg) {
  color: var(--fg-disabled);
}

.ui-button--sm {
  height: var(--control-height-sm);
  padding: 0 var(--space-3);
}

/* The buttons that act on what is being read, as against the ones on a toolbar. */
.ui-button--lg {
  height: 40px;
  padding: 0 var(--space-4);
}

.ui-button--icon-only {
  width: var(--control-height);
  padding: 0;
}

.ui-button--sm.ui-button--icon-only {
  width: var(--control-height-sm);
}

.ui-button--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--fg-on-accent);
}

.ui-button--primary:hover:not(:disabled) {
  border-color: transparent;
  background: color-mix(in srgb, var(--accent) 88%, var(--fg));
}

.ui-button--primary :deep(svg) {
  color: var(--fg-on-accent);
}

.ui-button--invisible {
  border-color: transparent;
  background: transparent;
  color: var(--fg-muted);
}

.ui-button--invisible:hover:not(:disabled) {
  border-color: transparent;
  background: var(--bg-muted);
  color: var(--fg);
}

.ui-button--danger {
  color: var(--danger);
}

.ui-button--danger :deep(svg) {
  color: var(--danger);
}

.ui-button--danger:hover:not(:disabled) {
  border-color: var(--danger);
  background: var(--danger);
  color: var(--fg-on-accent);
}

.ui-button--danger:hover:not(:disabled) :deep(svg) {
  color: var(--fg-on-accent);
}

.ui-button--link {
  gap: var(--space-1);
  height: auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: inherit;
  line-height: inherit;
  text-align: start;
  text-decoration: underline;
  text-decoration-color: var(--accent-border);
  text-underline-offset: var(--space-1);
  white-space: normal;
}

.ui-button--link.ui-button--sm {
  height: auto;
  padding: 0;
  font-size: var(--text-sm);
}

.ui-button--link:hover:not(:disabled) {
  border-color: transparent;
  background: none;
  text-decoration: underline;
  text-underline-offset: var(--space-1);
}

.ui-button--link:active:not(:disabled) {
  transform: none;
}

.ui-button--link :deep(svg) {
  color: inherit;
}

.ui-button--truncate > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
