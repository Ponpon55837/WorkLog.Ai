<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from "vue";
import { useFocusTrap } from "../../composables/useFocusTrap";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    open: boolean;
    label: string;
    modal?: boolean;
    width?: number;
    minWidth?: number;
    storageKey?: string;
    /** The row holding a list; the panel becomes its last column. Without one it opens over the page. */
    dock?: HTMLElement | null;
    /** False for a record shown beside a list before anyone chose it. */
    takeFocus?: boolean;
    /** How wide the panel must be for the side column to stand beside the body. */
    split?: "medium" | "wide";
    /** No line under the toolbar. */
    plainHeader?: boolean;
  }>(),
  {
    modal: true,
    width: 640,
    minWidth: 360,
    dock: null,
    takeFocus: true,
    split: "medium",
    plainHeader: false,
  },
);

const emit = defineEmits<{ close: []; resize: [width: number] }>();

const panel = ref<HTMLElement | null>(null);
const resizeStep = 32;
// Keep part of the page visible behind the panel even at the widest setting.
const viewportMargin = 160;
// Docked, the list beside the panel keeps at least this much; the stylesheet below holds the same number.
const dockListWidth = 320;
// The panel's width from which each `split` puts the side column beside the body; the container queries below hold the
// same numbers.
const splitWidths = { medium: 900, wide: 1100 };

const storedWidth = readStoredWidth();
// The width asked for; the one shown is this clamped to the room there is now.
let wantedWidth = storedWidth ?? props.width;
const currentWidth = ref(clampWidth(wantedWidth));
// Until someone picks a width, a docked panel takes what its row gives it.
const sized = ref(storedWidth !== undefined);
const shownWidth = ref(0);
// Whether the side column stands beside the body now, for a caller that places something in one or the other.
const beside = ref(false);
let observer: ResizeObserver | undefined;
const resizing = ref(false);

useFocusTrap(panel, toRef(props, "open"), {
  onEscape: () => emit("close"),
  lockScroll: coversPage,
  trapTab: coversPage,
  takeFocus: () => props.takeFocus,
});

const panelStyle = computed(() => ({
  ...(followsRow() ? {} : { "--panel-width": `${currentWidth.value}px` }),
  "--panel-default-width": `${props.width}px`,
  "--panel-min-width": `${props.minWidth}px`,
}));
const maxWidth = computed(() => clampWidth(Number.POSITIVE_INFINITY));

function coversPage(): boolean {
  return props.modal && !props.dock;
}

function followsRow(): boolean {
  return Boolean(props.dock) && !sized.value;
}

function storageId(): string | undefined {
  return props.storageKey ? `wi.side-panel-width.${props.storageKey}` : undefined;
}

function readStoredWidth(): number | undefined {
  const key = storageId();
  if (!key) {
    return undefined;
  }
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    // Storage can be unavailable (private mode, blocked site data); fall back to the default.
    return undefined;
  }
}

function writeStoredWidth(value: number): void {
  const key = storageId();
  if (!key) {
    return;
  }
  try {
    window.localStorage.setItem(key, String(Math.round(value)));
  } catch {
    // Remembering the width is a convenience only.
  }
}

function forgetWidth(): void {
  const key = storageId();
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Remembering the width is a convenience only.
  }
}

function clampWidth(value: number): number {
  const room = props.dock ? props.dock.clientWidth - dockListWidth : window.innerWidth - viewportMargin;
  const maxWidth = Math.max(props.minWidth, room);
  return Math.round(Math.min(Math.max(value, props.minWidth), maxWidth));
}

function setWidth(value: number, persist: boolean): void {
  if (persist) sized.value = true;
  currentWidth.value = clampWidth(value);
  emit("resize", currentWidth.value);
  if (persist) {
    wantedWidth = currentWidth.value;
    writeStoredWidth(currentWidth.value);
  }
}

/** Again after the room changed: the row can still be settling when the panel opens in it. */
function fitWidth(): void {
  if (!resizing.value) currentWidth.value = clampWidth(wantedWidth);
}

function onPointerMove(event: PointerEvent): void {
  // The panel's right edge stays put while its left edge follows the pointer.
  const edge = props.dock && panel.value ? panel.value.getBoundingClientRect().right : window.innerWidth;
  sized.value = true;
  setWidth(edge - event.clientX, false);
}

function stopResize(): void {
  if (!resizing.value) {
    return;
  }
  resizing.value = false;
  document.body.classList.remove("is-resizing-panel");
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", stopResize);
  window.removeEventListener("pointercancel", stopResize);
  wantedWidth = currentWidth.value;
  writeStoredWidth(currentWidth.value);
}

function startResize(event: PointerEvent): void {
  event.preventDefault();
  resizing.value = true;
  document.body.classList.add("is-resizing-panel");
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", stopResize);
  // A gesture the system takes over ends in this instead, with no pointerup to follow.
  window.addEventListener("pointercancel", stopResize);
}

/** Back to the default: in a row that is the row's share, over the page the panel's own width. */
function resetWidth(): void {
  if (!props.dock) {
    setWidth(props.width, true);
    return;
  }
  sized.value = false;
  wantedWidth = props.width;
  currentWidth.value = clampWidth(wantedWidth);
  forgetWidth();
}

function onResizeKey(event: KeyboardEvent): void {
  const delta = { ArrowLeft: resizeStep, ArrowRight: -resizeStep }[event.key];
  if (delta) {
    event.preventDefault();
    // From the width on screen: a remembered one can be wider than the room there is now.
    const from = followsRow() ? (panel.value?.offsetWidth ?? props.width) : currentWidth.value;
    setWidth(clampWidth(from) + delta, true);
  } else if (event.key === "Home") {
    event.preventDefault();
    resetWidth();
  }
}

// Report the (possibly remembered) width whenever the panel opens so a docked layout can make room.
watch(
  () => props.open,
  (open) => {
    if (open) {
      setWidth(wantedWidth, false);
    }
  },
  { immediate: true },
);

// The width on screen, for the separator to report, and the room in the row for a width someone chose.
watch(
  [panel, () => props.dock],
  ([element, dock]) => {
    observer?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") return;
    observer = new ResizeObserver(() => {
      shownWidth.value = element.offsetWidth;
      beside.value = element.clientWidth >= splitWidths[props.split];
      fitWidth();
    });
    observer.observe(element);
    if (dock) observer.observe(dock);
  },
  { flush: "post" },
);

onBeforeUnmount(() => {
  stopResize();
  observer?.disconnect();
});
</script>

<template>
  <Teleport :to="dock ?? 'body'">
    <Transition name="ui-side-panel-fade">
      <div v-if="open && coversPage()" class="ui-side-panel__backdrop" @click="emit('close')"></div>
    </Transition>
    <Transition name="ui-side-panel-slide" :css="!dock">
      <div
        v-if="open"
        ref="panel"
        :class="[
          'ui-side-panel',
          {
            'ui-side-panel--docked': !modal,
            'ui-side-panel--in-page': dock,
            'ui-side-panel--plain-header': plainHeader,
            'is-resizing': resizing,
          },
        ]"
        :style="panelStyle"
        :role="dock ? 'region' : 'dialog'"
        :aria-modal="coversPage() ? 'true' : undefined"
        :aria-label="label"
        tabindex="-1"
      >
        <div v-if="$slots.header" class="ui-side-panel__header" :data-reader-bar="plainHeader || undefined">
          <slot name="header" />
        </div>
        <!-- Two scroll containers when there is room: scrolling the text cannot move the column beside it. -->
        <div :class="['ui-side-panel__content', $slots.side && `ui-side-panel__content--split-${split}`]">
          <!-- WebKit does not put a scroll container in the Tab order by itself. -->
          <div
            class="ui-side-panel__body"
            :role="$slots.side ? 'group' : undefined"
            :aria-label="$slots.side ? label : undefined"
            :tabindex="$slots.side ? 0 : undefined"
          >
            <slot :beside="beside" />
          </div>
          <div
            v-if="$slots.side"
            class="ui-side-panel__side"
            role="group"
            :aria-label="t('ui.sidePanelAside', { label })"
            tabindex="0"
          >
            <slot name="side" :beside="beside" />
          </div>
        </div>
        <div v-if="$slots.footer" class="ui-side-panel__footer"><slot name="footer" /></div>
        <!-- Last in DOM order so the focus trap still lands on the panel content first. -->
        <div
          class="ui-side-panel__resize"
          role="separator"
          aria-orientation="vertical"
          :aria-label="t('ui.resize', { label })"
          :aria-valuenow="followsRow() && shownWidth ? shownWidth : clampWidth(currentWidth)"
          :aria-valuemin="minWidth"
          :aria-valuemax="maxWidth"
          tabindex="0"
          :title="t('ui.dragToResizeArrowKeys')"
          @pointerdown="startResize"
          @keydown="onResizeKey"
          @dblclick="resetWidth"
        ></div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ui-side-panel__backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: var(--bg-overlay);
}

.ui-side-panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 41;
  display: flex;
  flex-direction: column;
  width: min(var(--panel-width), 100%);
  border-left: 1px solid var(--border);
  background: var(--bg-canvas);
  box-shadow: var(--shadow-panel);
  outline: none;
  container: side-panel / inline-size;
}

/* A record to read stands on the reading area's fill at every width. */
.ui-side-panel--plain-header {
  background: var(--bg-surface);
}

.ui-side-panel--docked {
  top: var(--shell-top-height);
  bottom: var(--shell-bottom-height);
  z-index: 30;
}

.ui-side-panel--in-page {
  position: relative;
  top: 0;
  flex: 0 0 var(--panel-width, var(--dock-panel-width, var(--panel-default-width)));
  width: auto;
  min-width: 0;
  /* Never below its own minimum, unless the row itself is narrower. */
  max-width: max(calc(100% - 320px), min(var(--panel-min-width), 100%));
  /* The fill sets the reading area apart from the list; no line does. */
  border-left: 0;
  background: var(--bg-surface);
  box-shadow: none;
}

.ui-side-panel__header {
  padding: var(--space-4) var(--space-6);
  border-bottom: 1px solid var(--border);
  background: var(--bg-surface);
}

/* A toolbar that reads as part of the page: no line sets it apart. */
.ui-side-panel--plain-header > .ui-side-panel__header {
  border-bottom: 0;
  padding-block: var(--space-3);
  background: inherit;
}

/*
 * What scrolls is also what its content is positioned against. An absolutely positioned child (a `.sr-only` label)
 * would otherwise stand outside the scroll box, and stretch the page until the whole of it can be scrolled.
 */
.ui-side-panel__content,
.ui-side-panel__body,
.ui-side-panel__side {
  position: relative;
}

.ui-side-panel__content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.ui-side-panel__body,
.ui-side-panel__side {
  padding: var(--space-4) var(--space-6) var(--space-8);
}

.ui-side-panel__side {
  padding-top: 0;
}

@container side-panel (min-width: 900px) {
  .ui-side-panel__content--split-medium {
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 800px) clamp(320px, 36%, 520px);
    overflow: hidden;
  }

  .ui-side-panel__content--split-medium > * {
    padding-top: var(--space-4);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}

/* Below its split the side scrolls with the text, so a slot can place part of it beside the text. */
@container side-panel (max-width: 1099.98px) {
  .ui-side-panel__content--split-wide > .ui-side-panel__side {
    position: static;
  }
}

@container side-panel (min-width: 1100px) {
  .ui-side-panel__content--split-wide {
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 800px) clamp(320px, 36%, 520px);
    overflow: hidden;
  }

  .ui-side-panel__content--split-wide > * {
    padding-top: var(--space-4);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* The facts' first name stands where it does on every page. */
  .ui-side-panel__content--split-wide > .ui-side-panel__side {
    padding-top: calc(var(--space-4) + var(--space-1));
  }
}

/*
 * A docked panel is the reading area: the text keeps the design's gutter, centred with a measure of 640px, or 864px
 * once a facts column fits (640 + 48 + 176), and 1312px from 1100px. A page whose content wants the whole width sets --reader-measure.
 * The toolbar starts 48px in at every width, where the page's actions line up.
 */
.ui-side-panel--in-page {
  --reader-gutter: var(--space-12);
}

/* The text starts 12px under the toolbar, where every reading area's does. */
.ui-side-panel--in-page.ui-side-panel--plain-header .ui-side-panel__body {
  padding-top: var(--space-3);
}

.ui-side-panel--in-page .ui-side-panel__header {
  padding-right: var(--space-4);
  padding-left: var(--space-12);
}

.ui-side-panel--in-page .ui-side-panel__body,
.ui-side-panel--in-page .ui-side-panel__side {
  padding-inline: max(var(--reader-gutter), (100% - var(--reader-measure, 640px)) / 2);
}

/* A section left open at the end of the text already keeps its own distance from what stacks under it. */
.ui-side-panel--in-page .ui-side-panel__body:has(+ .ui-side-panel__side):has(.ui-disclosure[open]:last-child) {
  padding-bottom: var(--space-1);
}

@container side-panel (min-width: 900px) {
  .ui-side-panel--in-page .ui-side-panel__body,
  .ui-side-panel--in-page .ui-side-panel__side {
    padding-inline: max(var(--reader-gutter), (100% - var(--reader-measure, 864px)) / 2);
  }

  /* Two columns: the text's own right gutter is the gap between them. */
  .ui-side-panel--in-page .ui-side-panel__content--split-medium > .ui-side-panel__side {
    padding-left: 0;
  }
}

/* Wide enough for the design's full column, the text stops moving in towards the middle. */
@container side-panel (min-width: 1100px) {
  .ui-side-panel--in-page .ui-side-panel__body,
  .ui-side-panel--in-page .ui-side-panel__side {
    padding-inline: max(var(--reader-gutter), (100% - var(--reader-measure, 1312px)) / 2);
  }

  .ui-side-panel--in-page .ui-side-panel__content--split-wide > .ui-side-panel__side {
    padding-left: 0;
  }
}

@media (max-width: 1279px) {
  .ui-side-panel--in-page {
    --reader-gutter: var(--space-8);
  }
}

.ui-side-panel__footer {
  padding: var(--space-2) var(--space-6);
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-side-panel__resize {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -4px;
  width: 8px;
  cursor: col-resize;
  outline: none;
  touch-action: none;
}

.ui-side-panel__resize::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  background: transparent;
  content: "";
  transition: background 0.15s;
}

.ui-side-panel__resize:hover::after,
.ui-side-panel__resize:focus-visible::after,
.ui-side-panel.is-resizing .ui-side-panel__resize::after {
  background: var(--accent);
}

.ui-side-panel-fade-enter-active {
  transition: opacity var(--duration-base) var(--ease-out);
}

.ui-side-panel-fade-leave-active {
  transition: opacity var(--duration-fast) var(--ease-standard);
}

.ui-side-panel-fade-enter-from,
.ui-side-panel-fade-leave-to {
  opacity: 0;
}

.ui-side-panel-slide-enter-active {
  transition: transform var(--duration-slow) var(--ease-out);
}

.ui-side-panel-slide-leave-active {
  transition: transform var(--duration-fast) var(--ease-standard);
}

.ui-side-panel-slide-enter-from,
.ui-side-panel-slide-leave-to {
  transform: translateX(100%);
}

@media (max-width: 639px) {
  .ui-side-panel {
    width: 100%;
  }

  .ui-side-panel__header,
  .ui-side-panel__body,
  .ui-side-panel__side,
  .ui-side-panel__footer {
    padding-right: var(--space-4);
    padding-left: var(--space-4);
  }

  /* The panel is full screen on phones, so there is nothing to resize. */
  .ui-side-panel__resize {
    display: none;
  }
}

/* A phone's reading toolbar sits near the edge, so that its icons line up with the text. */
@media (max-width: 767px) {
  .ui-side-panel--plain-header > .ui-side-panel__header {
    padding-right: var(--space-1);
    padding-left: var(--space-1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-side-panel-slide-enter-active,
  .ui-side-panel-slide-leave-active,
  .ui-side-panel-fade-enter-active,
  .ui-side-panel-fade-leave-active,
  .ui-side-panel__resize::after {
    transition: none;
  }
}
</style>
