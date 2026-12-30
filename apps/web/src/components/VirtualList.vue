<script setup lang="ts" generic="T">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRowWindow } from "../composables/useRowWindow";
import { t } from "../i18n";
import { panelFillHeight } from "../utils/panel-fill";

const props = withDefaults(
  defineProps<{
    items: readonly T[];
    /**
     * One DOM node per item, so focus stays on its item when others leave, and the first item in view stays where it is
     * when the items are read again; must be unique within the list. Without it an item is known by its content.
     */
    itemKey?: (item: T) => string | number;
    /**
     * Which list this is, from what it was asked for (filters, page, the record it belongs to). A new value starts the
     * next items at the top. Without it only items that share nothing with the last ones do.
     */
    listId?: string;
    enabled?: boolean;
    estimateItemHeight?: number;
    overscan?: number;
    label?: string;
    maxHeight?: string;
    fitViewport?: boolean;
    fitViewportToPanel?: boolean;
    fillAvailableSpace?: boolean;
    growToViewport?: boolean;
  }>(),
  {
    enabled: false,
    estimateItemHeight: 96,
    overscan: 4,
    maxHeight: "min(68vh, 720px)",
    fitViewport: false,
    fitViewportToPanel: false,
    fillAvailableSpace: false,
    growToViewport: false,
  },
);

defineSlots<{
  default(props: { item: T; index: number }): unknown;
}>();

/** Below this, a list grown to the viewport would be too short to scroll comfortably; keep `maxHeight`. */
const GROW_MIN_HEIGHT = 180;

const viewport = ref<HTMLElement | null>(null);
const viewportHeight = ref(480);
const fitViewportPanelHeight = ref<number | null>(null);
const fitViewportPanelFillsAvailableSpace = ref(false);
const fitViewportPanelSharedFill = ref(false);
const grownMaxHeight = ref<number | null>(null);
let viewportResizeObserver: ResizeObserver | undefined;
let fitViewportContentObserver: ResizeObserver | undefined;
let fitViewportMain: HTMLElement | null = null;
let growMain: HTMLElement | null = null;
let growObserver: ResizeObserver | undefined;

const {
  startIndex,
  endIndex,
  visibleRows,
  topSpacerHeight,
  bottomSpacerHeight,
  keys,
  elements,
  setRowElement,
  handleScroll,
  scrollToIndex,
} = useRowWindow<T>({
  viewport,
  viewportHeight,
  enabled: () => props.enabled,
  items: () => props.items,
  itemKey: () => props.itemKey,
  listId: () => props.listId,
  estimatedHeight: () => props.estimateItemHeight,
  overscan: () => props.overscan,
});
const focusableSelector = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusableElements(index: number): HTMLElement[] {
  const item = elements.get(keys.value[index]!);
  if (!item) {
    return [];
  }

  return Array.from(item.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (element) =>
      !element.hidden && element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0,
  );
}

async function focusItemEdge(index: number, edge: "first" | "last"): Promise<void> {
  await scrollToIndex(index);

  const item = elements.get(keys.value[index]!);
  if (!item) {
    return;
  }

  const focusableElements = getFocusableElements(index);
  const focusTarget = edge === "first" ? focusableElements[0] : focusableElements.at(-1);
  if (focusTarget) {
    focusTarget.focus({ preventScroll: true });
    return;
  }

  item.tabIndex = -1;
  item.focus({ preventScroll: true });
}

/** Scrolls to an item, drawn or not, and hands it the keyboard. A list that is not virtual draws them all itself. */
function focusItem(index: number): Promise<void> {
  return focusItemEdge(index, "first");
}

function handleKeydown(event: KeyboardEvent): void {
  if (!props.enabled || event.key !== "Tab" || !(event.target instanceof HTMLElement)) {
    return;
  }

  const item = event.target.closest<HTMLElement>(".virtual-list-item");
  if (!item || !viewport.value?.contains(item)) {
    return;
  }

  const itemIndex = Number(item.dataset.virtualIndex);
  if (!Number.isInteger(itemIndex)) {
    return;
  }

  const focusableElements = getFocusableElements(itemIndex);
  const focusIndex = focusableElements.indexOf(event.target);

  if (event.shiftKey && itemIndex === startIndex.value && focusIndex === 0 && itemIndex > 0) {
    event.preventDefault();
    void focusItemEdge(itemIndex - 1, "last");
    return;
  }

  if (
    !event.shiftKey &&
    itemIndex === endIndex.value - 1 &&
    focusIndex === focusableElements.length - 1 &&
    itemIndex < props.items.length - 1
  ) {
    event.preventDefault();
    void focusItemEdge(itemIndex + 1, "first");
  }
}

function updateViewportHeight(): void {
  viewportHeight.value = viewport.value?.clientHeight || 480;
}

function keepFitViewportPanelVisible(): void {
  const list = viewport.value;
  const panel = list?.closest<HTMLElement>(".ui-box");
  const main = fitViewportMain;
  const footer = panel?.querySelector<HTMLElement>(".ui-box__footer");
  if (
    !props.fitViewport ||
    (props.fillAvailableSpace && fitViewportPanelFillsAvailableSpace.value) ||
    (props.fitViewportToPanel && fitViewportPanelHeight.value !== null && !fitViewportPanelFillsAvailableSpace.value) ||
    !panel ||
    !footer ||
    !main
  ) {
    return;
  }

  const bottomInset =
    fitViewportPanelFillsAvailableSpace.value && !props.fillAvailableSpace
      ? Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--space-6")) || 24
      : 0;
  const overflow = footer.getBoundingClientRect().bottom - (main.getBoundingClientRect().bottom - bottomInset);
  if (overflow > 1) {
    main.scrollTop = Math.min(main.scrollTop + overflow, main.scrollHeight - main.clientHeight);
  }
}

function getDefaultFitViewportHeight(): number {
  const mobile = window.matchMedia("(max-width: 639px)").matches;
  const rem = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
  const calculated = window.innerHeight - (mobile ? 36 : 30) * rem;
  return mobile ? Math.max(180, calculated) : Math.min(360, Math.max(180, calculated));
}

function updateFitViewportPanelHeight(): void {
  const list = viewport.value;
  const main = fitViewportMain;
  if (!props.enabled || !props.fitViewport || !props.fitViewportToPanel || !list || !main) {
    fitViewportPanelFillsAvailableSpace.value = false;
    fitViewportPanelSharedFill.value = false;
    return;
  }

  const panel = list.closest<HTMLElement>(".ui-box");
  const body = list.parentElement;
  const mainBottom = main.getBoundingClientRect().bottom;
  const listTop = list.getBoundingClientRect().top;
  const footerHeight = panel?.querySelector<HTMLElement>(".ui-box__footer")?.getBoundingClientRect().height ?? 0;
  const borderBottom = panel ? Number.parseFloat(window.getComputedStyle(panel).borderBottomWidth) || 0 : 0;
  const fillsAvailableSpace = props.fillAvailableSpace && !window.matchMedia("(max-width: 639px)").matches;
  const bottomInset =
    Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--space-6")) || 24;

  let trailingHeight = 0;
  if (body) {
    const siblings = Array.from(body.children);
    const listIndex = siblings.indexOf(list);
    const lastTrailingSibling = siblings
      .slice(listIndex + 1)
      .reverse()
      .find((element) => element.getBoundingClientRect().height > 0);
    if (lastTrailingSibling) {
      const trailingRect = lastTrailingSibling.getBoundingClientRect();
      const trailingMargin = Number.parseFloat(window.getComputedStyle(lastTrailingSibling).marginBottom) || 0;
      trailingHeight = Math.max(0, trailingRect.bottom + trailingMargin - list.getBoundingClientRect().bottom);
    }
  }

  const nextHeight = panelFillHeight({
    mainBottom,
    bottomInset,
    listTop,
    trailingHeight,
    footerHeight,
    borderBottom,
  });

  if (fillsAvailableSpace) {
    if (nextHeight <= 0) {
      fitViewportPanelHeight.value = null;
      fitViewportPanelFillsAvailableSpace.value = false;
      fitViewportPanelSharedFill.value = false;
      return;
    }

    fitViewportPanelHeight.value = Math.max(180, nextHeight);
    fitViewportPanelFillsAvailableSpace.value = true;
    fitViewportPanelSharedFill.value = true;
    return;
  }

  if (nextHeight <= 0) {
    fitViewportPanelHeight.value = null;
    fitViewportPanelFillsAvailableSpace.value = false;
    fitViewportPanelSharedFill.value = false;
    return;
  }

  if (footerHeight > 0 && nextHeight < getDefaultFitViewportHeight()) {
    fitViewportPanelHeight.value = null;
    fitViewportPanelFillsAvailableSpace.value = false;
    fitViewportPanelSharedFill.value = false;
    return;
  }

  fitViewportPanelFillsAvailableSpace.value = footerHeight === 0;
  fitViewportPanelSharedFill.value = false;
  if (fitViewportPanelHeight.value === null || Math.abs(fitViewportPanelHeight.value - nextHeight) > 1) {
    fitViewportPanelHeight.value = nextHeight;
  }
}

function updateGrownMaxHeight(): void {
  const list = viewport.value;
  const main = growMain;
  if (!props.growToViewport || !list || !main) {
    grownMaxHeight.value = null;
    return;
  }
  const panel = list.closest<HTMLElement>(".ui-box");
  const footerHeight = panel?.querySelector<HTMLElement>(".ui-box__footer")?.getBoundingClientRect().height ?? 0;
  const borderBottom = panel ? Number.parseFloat(window.getComputedStyle(panel).borderBottomWidth) || 0 : 0;
  const bottomInset =
    Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--space-6")) || 24;
  const listTopInPage = list.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const available = Math.floor(main.clientHeight - listTopInPage - footerHeight - borderBottom - bottomInset);
  const next = available >= GROW_MIN_HEIGHT ? available : null;
  if (next === null || grownMaxHeight.value === null || Math.abs(grownMaxHeight.value - next) > 1) {
    grownMaxHeight.value = next;
  }
}

function handleFitViewportResize(): void {
  updateFitViewportPanelHeight();
  keepFitViewportPanelVisible();
}

/** What stands around the items changes with them, such as the pagination below the list. */
async function updateAfterDraw(): Promise<void> {
  await nextTick();
  updateViewportHeight();
  updateFitViewportPanelHeight();
}

watch([keys, () => props.enabled], updateAfterDraw);

onMounted(() => {
  updateViewportHeight();
  if (props.fitViewport) {
    fitViewportMain = viewport.value?.closest<HTMLElement>("#main") ?? null;
    const content = fitViewportMain?.querySelector<HTMLElement>(".app-shell__content");
    if (content && typeof ResizeObserver !== "undefined") {
      fitViewportContentObserver = new ResizeObserver(handleFitViewportResize);
      fitViewportContentObserver.observe(content);
      if (fitViewportMain) {
        fitViewportContentObserver.observe(fitViewportMain);
      }
    }
    window.addEventListener("resize", handleFitViewportResize);
    updateFitViewportPanelHeight();
    void nextTick(handleFitViewportResize);
  }
  if (props.growToViewport) {
    growMain = viewport.value?.closest<HTMLElement>("#main") ?? null;
    const content = growMain?.querySelector<HTMLElement>(".app-shell__content");
    if (growMain && content && typeof ResizeObserver !== "undefined") {
      // Content above the list (e.g. an inbox that fills in) moves the list, so watch the whole page.
      growObserver = new ResizeObserver(updateGrownMaxHeight);
      growObserver.observe(growMain);
      growObserver.observe(content);
    }
    window.addEventListener("resize", updateGrownMaxHeight);
    void nextTick(updateGrownMaxHeight);
  }
  if (typeof ResizeObserver === "undefined") {
    return;
  }

  viewportResizeObserver = new ResizeObserver(updateViewportHeight);
  if (viewport.value) {
    viewportResizeObserver.observe(viewport.value);
  }
});

onBeforeUnmount(() => {
  viewportResizeObserver?.disconnect();
  fitViewportContentObserver?.disconnect();
  growObserver?.disconnect();
  window.removeEventListener("resize", handleFitViewportResize);
  window.removeEventListener("resize", updateGrownMaxHeight);
  fitViewportMain = null;
  growMain = null;
});

defineExpose({ scrollToIndex, focusItem });
</script>

<template>
  <div
    ref="viewport"
    class="virtual-list"
    :class="{
      'virtual-list-disabled': !enabled,
      'virtual-list-fit-viewport': fitViewport,
      'virtual-list-fit-viewport-to-panel': fitViewport && fitViewportToPanel && fitViewportPanelHeight !== null,
      'virtual-list-fit-viewport-to-panel-fill': fitViewportPanelFillsAvailableSpace && fitViewportPanelHeight !== null,
      'virtual-list-fit-viewport-to-panel-shared-fill': enabled && fitViewportPanelSharedFill,
    }"
    :style="
      enabled && fitViewport && fitViewportToPanel && fitViewportPanelHeight !== null
        ? { '--virtual-list-panel-height': `${fitViewportPanelHeight}px` }
        : enabled && !fitViewport
          ? { maxHeight: grownMaxHeight !== null ? `${grownMaxHeight}px` : maxHeight }
          : undefined
    "
    :role="enabled ? 'list' : undefined"
    :aria-label="enabled ? (label ?? t('ui.scrollableList')) : undefined"
    :tabindex="enabled ? 0 : undefined"
    @scroll="handleScroll"
    @keydown="handleKeydown"
  >
    <template v-if="!enabled">
      <template v-for="(item, index) in items" :key="keys[index]">
        <slot :item="item" :index="index" />
      </template>
    </template>
    <template v-else>
      <div class="virtual-list-spacer" :style="{ height: `${topSpacerHeight}px` }" aria-hidden="true"></div>
      <div
        v-for="row in visibleRows"
        :key="row.key"
        class="virtual-list-item"
        role="listitem"
        :aria-setsize="items.length"
        :aria-posinset="row.index + 1"
        :data-virtual-index="row.index"
        :ref="(element) => setRowElement(row.key, element)"
      >
        <slot :item="row.item" :index="row.index" />
      </div>
      <div class="virtual-list-spacer" :style="{ height: `${bottomSpacerHeight}px` }" aria-hidden="true"></div>
    </template>
  </div>
</template>

<style scoped>
.virtual-list {
  width: 100%;
}

.virtual-list:not(.virtual-list-disabled) {
  overflow-y: auto;
  overscroll-behavior: contain;
  /* useRowWindow keeps the first row in view in place; the browser doing it too would move the list twice. */
  overflow-anchor: none;
  scrollbar-gutter: stable;
}

.virtual-list-fit-viewport {
  height: min(360px, max(180px, calc(100dvh - 30rem)));
  max-height: min(360px, max(180px, calc(100dvh - 30rem)));
}

@media (max-width: 639px) {
  .virtual-list-fit-viewport {
    height: max(180px, calc(100dvh - 36rem));
    max-height: max(180px, calc(100dvh - 36rem));
  }
}

.virtual-list-fit-viewport-to-panel {
  height: min(var(--virtual-list-panel-height, 0px), min(360px, max(180px, calc(100dvh - 30rem))));
  max-height: min(var(--virtual-list-panel-height, 0px), min(360px, max(180px, calc(100dvh - 30rem))));
}

.virtual-list-fit-viewport-to-panel-fill {
  height: min(var(--virtual-list-panel-height, 0px), 720px);
  max-height: min(var(--virtual-list-panel-height, 0px), 720px);
}

@media (max-width: 639px) {
  .virtual-list-fit-viewport-to-panel {
    height: min(var(--virtual-list-panel-height, 0px), max(180px, calc(100dvh - 36rem)));
    max-height: min(var(--virtual-list-panel-height, 0px), max(180px, calc(100dvh - 36rem)));
  }
}

.virtual-list-fit-viewport-to-panel-shared-fill {
  height: var(--virtual-list-panel-height, 0px);
  max-height: var(--virtual-list-panel-height, 0px);
}

.virtual-list-disabled {
  display: contents;
}

.virtual-list-item {
  min-width: 0;
}

.virtual-list-spacer {
  width: 100%;
  pointer-events: none;
}
</style>
