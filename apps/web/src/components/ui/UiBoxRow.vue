<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    clickable?: boolean;
    title?: string;
    meta?: string;
    tag?: string;
    /** The row whose record is open beside the list. */
    selected?: boolean;
    wrapTrailing?: boolean;
    /** The row button's place in the Tab order, for a list that is one tab stop. */
    buttonTabindex?: number;
  }>(),
  {
    clickable: false,
    tag: "div",
    wrapTrailing: false,
    buttonTabindex: undefined,
  },
);

const emit = defineEmits<{ select: [] }>();

/** A meta element with a tooltip stands above the stretched link, so a click on it has to choose the row itself. */
function selectFromMeta(event: MouseEvent): void {
  if (props.clickable && !(event.target as Element).closest("a, button")) emit("select");
}
</script>

<template>
  <component
    :is="tag"
    :class="[
      'ui-box-row',
      { 'ui-box-row--clickable': clickable, 'is-selected': selected, 'ui-box-row--wrap-trailing': wrapTrailing },
    ]"
  >
    <div v-if="$slots.leading" class="ui-box-row__leading"><slot name="leading" /></div>
    <div class="ui-box-row__main">
      <div class="ui-box-row__title">
        <button
          v-if="clickable"
          type="button"
          class="ui-box-row__link"
          :tabindex="buttonTabindex"
          :aria-current="selected || undefined"
          @click="emit('select')"
        >
          <slot name="title">{{ title }}</slot>
        </button>
        <span v-else class="ui-box-row__text"
          ><slot name="title">{{ title }}</slot></span
        >
        <slot name="labels" />
      </div>
      <div v-if="meta || $slots.meta" class="ui-box-row__meta" @click="selectFromMeta">
        <slot name="meta">{{ meta }}</slot>
      </div>
      <slot />
    </div>
    <div v-if="$slots.trailing" class="ui-box-row__trailing"><slot name="trailing" /></div>
  </component>
</template>

<style scoped>
.ui-box-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--border-muted);
}

.ui-box-row:first-child {
  border-top: 0;
}

.ui-box-row--clickable {
  transition: background-color var(--duration-instant) ease-out;
}

.ui-box-row--clickable:hover {
  background: color-mix(in srgb, var(--bg-muted) 55%, var(--bg-surface));
}

.ui-box-row.is-selected {
  background: var(--accent-soft);
}

.ui-box-row__leading {
  display: flex;
  padding-top: 2px;
  color: var(--fg-muted);
}

.ui-box-row__main {
  flex: 1;
  min-width: 0;
}

.ui-box-row__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  min-width: 0;
}

.ui-box-row__link,
.ui-box-row__text {
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 500;
  text-align: left;
  overflow-wrap: anywhere;
}

.ui-box-row.is-selected .ui-box-row__link {
  font-weight: 600;
}

.ui-box-row__link::after {
  content: "";
  position: absolute;
  inset: 0;
}

.ui-box-row__link:focus-visible {
  outline: none;
}

.ui-box-row__link:focus-visible::after {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.ui-box-row__meta {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Elements carrying a tooltip (e.g. <time title>) sit above the stretched link so hover still works. */
.ui-box-row__meta :deep([title]) {
  position: relative;
  z-index: 1;
}

.ui-box-row--wrap-trailing {
  flex-wrap: wrap;
}

.ui-box-row--wrap-trailing > .ui-box-row__main {
  flex-basis: 12rem;
}

.ui-box-row--wrap-trailing > .ui-box-row__trailing {
  max-width: 100%;
  margin-left: auto;
}

.ui-box-row__trailing {
  position: relative;
  z-index: 1;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--space-2);
}

@media (max-width: 639px) {
  .ui-box-row__trailing :deep(.hide-sm) {
    display: none;
  }
}
</style>
