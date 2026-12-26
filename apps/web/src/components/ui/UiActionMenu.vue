<script setup lang="ts" generic="T extends string | number">
import { computed, nextTick, watch } from "vue";
import { PhCheck, PhCaretDown } from "@phosphor-icons/vue";
import { usePopover } from "../../composables/usePopover";
import type { IconComponent, SelectOption } from "./types";
import UiSpinner from "./UiSpinner.vue";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    label: string;
    items: readonly SelectOption<T>[];
    header?: string;
    /** Replaces the visible label as the trigger's accessible name when several menus share one label. */
    ariaLabel?: string;
    icon?: IconComponent;
    align?: "start" | "end";
    defaultValue?: T;
    /** "nav" is an entry of the main navigation: a large icon over its label, without a caret. */
    variant?: "filter" | "button" | "nav";
    size?: "md" | "sm";
    hideLabelOnMobile?: boolean;
    /** Only the icon: no text and no caret; the label names the button and its tooltip. */
    iconOnly?: boolean;
    iconWeight?: "bold" | "regular" | "fill";
    /** The page on screen is one this menu leads to. */
    current?: boolean;
    /** A lasting condition shown as a dot on the icon; the text is its name and tooltip. */
    status?: string;
    /** A sentence under the header that explains the menu's place, not an entry of it. */
    note?: string;
    loading?: boolean;
  }>(),
  { align: "start", variant: "filter", size: "md" },
);

const emit = defineEmits<{ select: [value: T] }>();
const model = defineModel<T>();
const { open, trigger, panel, style, toggle, close } = usePopover({ align: computed(() => props.align), width: 260 });
const applied = computed(
  () => model.value !== undefined && props.defaultValue !== undefined && model.value !== props.defaultValue,
);
const appliedText = computed(() => {
  const selected = applied.value ? props.items.find((item) => item.value === model.value) : undefined;
  return selected ? t("ui.filterValue", { label: props.label, value: selected.label }) : undefined;
});

const accessibleName = computed(() => {
  if (!props.ariaLabel) return undefined;
  return appliedText.value
    ? t("ui.filterValue", { label: props.ariaLabel, value: appliedText.value })
    : props.ariaLabel;
});

function choose(value: T): void {
  if (model.value !== undefined || props.defaultValue !== undefined) {
    model.value = value;
  }
  emit("select", value);
  close();
  trigger.value?.focus();
}

function itemButtons(): HTMLButtonElement[] {
  return Array.from(
    panel.value?.querySelectorAll<HTMLButtonElement>("button[role='menuitemradio'], button[role='menuitem']") ?? [],
  );
}

function moveFocus(event: KeyboardEvent): void {
  const buttons = itemButtons();
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    buttons[(index + 1) % buttons.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
  } else if (event.key === "Tab") {
    close();
  }
}

watch(open, async (value) => {
  if (value) {
    await nextTick();
    const buttons = itemButtons();
    (buttons.find((button) => button.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  }
});
</script>

<template>
  <button
    ref="trigger"
    type="button"
    :class="[
      'ui-action-menu__trigger',
      `ui-action-menu__trigger--${variant}`,
      `ui-action-menu__trigger--${size}`,
      {
        'is-applied': applied,
        'is-open': open,
        'is-current': current,
        'ui-action-menu__trigger--icon': iconOnly,
      },
    ]"
    aria-haspopup="menu"
    :aria-expanded="open"
    :aria-busy="loading || undefined"
    :aria-current="current || undefined"
    :disabled="loading"
    :title="iconOnly ? (accessibleName ?? label) : appliedText"
    :aria-label="iconOnly ? (accessibleName ?? label) : accessibleName"
    @click="toggle"
  >
    <UiSpinner v-if="loading" :size="14" />
    <component
      :is="icon"
      v-else-if="icon"
      :size="variant === 'nav' ? 24 : iconOnly ? 20 : 18"
      :weight="iconWeight"
      aria-hidden="true"
    />
    <span
      v-if="!iconOnly"
      :class="[
        'ui-action-menu__text',
        { 'ui-action-menu__label--hide-sm': hideLabelOnMobile, 'ui-action-menu__text--value': appliedText },
      ]"
      >{{ appliedText ?? label }}</span
    >
    <span v-if="applied && hideLabelOnMobile" class="ui-action-menu__dot" aria-hidden="true"></span>
    <PhCaretDown v-if="!iconOnly && variant !== 'nav'" :size="16" aria-hidden="true" />
    <span v-if="status" class="ui-action-menu__status" :title="status"
      ><span class="sr-only">{{ status }}</span></span
    >
  </button>
  <Teleport to="body">
    <div
      v-if="open"
      ref="panel"
      class="ui-action-menu__panel"
      :style="style"
      role="menu"
      :aria-label="header ?? label"
      @keydown="moveFocus"
    >
      <div v-if="header" class="ui-action-menu__header">{{ header }}</div>
      <p v-if="note" class="ui-action-menu__note">{{ note }}</p>
      <button
        v-for="item in items"
        :key="String(item.value)"
        type="button"
        :role="model !== undefined ? 'menuitemradio' : 'menuitem'"
        :aria-checked="model !== undefined ? model === item.value : undefined"
        :class="['ui-action-menu__item', { 'is-disabled': item.disabled }]"
        :aria-disabled="item.disabled || undefined"
        @click="item.disabled || choose(item.value)"
      >
        <span v-if="model !== undefined" class="ui-action-menu__check">
          <PhCheck v-if="model === item.value" :size="18" aria-hidden="true" />
        </span>
        <component
          :is="item.icon"
          v-if="item.icon"
          :size="18"
          :class="['ui-action-menu__item-icon', item.tone && `tone-${item.tone}`]"
          aria-hidden="true"
        />
        <span class="ui-action-menu__item-copy">
          <span>{{ item.label }}</span>
          <small v-if="item.description">{{ item.description }}</small>
        </span>
        <span v-if="item.count !== undefined" class="ui-action-menu__count">{{ item.count }}</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.ui-action-menu__trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--control-height-sm);
  padding: 0 var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
}

.ui-action-menu__status {
  position: absolute;
  top: 8px;
  left: calc(50% + 8px);
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--danger);
}

.ui-action-menu__note {
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-muted);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-action-menu__trigger--icon {
  justify-content: center;
  width: var(--control-height-sm);
  padding: 0;
}

.ui-action-menu__trigger:hover,
.ui-action-menu__trigger.is-open {
  background: var(--bg-muted);
  color: var(--fg);
}

.ui-action-menu__trigger.is-applied {
  color: var(--accent);
  font-weight: 600;
}

.ui-action-menu__text--value {
  max-width: 20ch;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ui-action-menu__trigger--sm .ui-action-menu__text--value {
  max-width: 14ch;
}

.ui-action-menu__dot {
  display: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--accent);
}

.ui-action-menu__trigger--button {
  height: var(--control-height);
  padding: 0 var(--space-3);
  border-color: var(--border);
  background: var(--bg-surface);
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 500;
}

.ui-action-menu__trigger--button.is-applied {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}

.ui-action-menu__trigger--button.ui-action-menu__trigger--sm {
  height: var(--control-height-sm);
  padding: 0 var(--space-2);
  font-size: var(--text-sm);
}

.ui-action-menu__trigger--button:hover,
.ui-action-menu__trigger--button.is-open {
  border-color: var(--border-strong);
  background: var(--bg-muted);
}

.ui-action-menu__trigger :deep(svg) {
  color: var(--fg-muted);
}

.ui-action-menu__trigger.is-applied :deep(svg) {
  color: var(--accent);
}

.ui-action-menu__panel {
  animation: wi-drop-in var(--duration-fast) var(--ease-out);
  transform-origin: top;
  position: fixed;
  z-index: 60;
  max-height: min(420px, 70vh);
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-outer);
  background: var(--bg-surface);
  box-shadow: var(--shadow-popover);
}

.ui-action-menu__header {
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-muted);
  color: var(--fg);
  font-size: var(--text-sm);
  font-weight: 600;
}

.ui-action-menu__item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 0;
  border-top: 1px solid var(--border-muted);
  background: none;
  color: var(--fg);
  font-size: var(--text-sm);
  text-align: left;
}

.ui-action-menu__header + .ui-action-menu__item,
.ui-action-menu__item:first-child {
  border-top: 0;
}

.ui-action-menu__item {
  transition: background-color var(--duration-instant) ease-out;
}

.ui-action-menu__item.is-disabled {
  color: var(--fg-muted);
  cursor: not-allowed;
}

.ui-action-menu__item:hover,
.ui-action-menu__item:focus-visible {
  outline: none;
  background: var(--bg-muted);
}

.ui-action-menu__check {
  display: inline-flex;
  width: 16px;
  color: var(--accent);
}

.ui-action-menu__item-icon {
  color: var(--fg-muted);
}

.ui-action-menu__item-copy {
  display: grid;
  flex: 1;
  min-width: 0;
}

.ui-action-menu__item-copy small {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-action-menu__count {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-accent {
  color: var(--accent);
}
.tone-done {
  color: var(--done);
}

@media (max-width: 639px) {
  .ui-action-menu__text--value {
    max-width: 16ch;
  }

  .ui-action-menu__label--hide-sm {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
  }

  .ui-action-menu__dot {
    display: inline-block;
  }
}
</style>
