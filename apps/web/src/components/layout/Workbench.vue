<script setup lang="ts">
import { computed, inject, onBeforeUnmount, useTemplateRef, watch } from "vue";
import { PhMagnifyingGlass } from "@phosphor-icons/vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderDock, useReaderFull } from "../../composables/useReaderDock";
import { watchFullTarget } from "../../composables/useShellKeys";
import { openSearchKey } from "./navigation";
import { t } from "../../i18n";

/**
 * A page as columns that scroll on their own: the list (`head` and `foot` stay put), the reader, and the reader's
 * `side`. A UiSidePanel docked into the row takes the reader's place. Below 768px one column shows at a time.
 */
const props = withDefaults(
  defineProps<{
    /** The side column holds only the record's facts, so it is that narrow and the toolbar spans it. */
    facts?: boolean;
    /** Names the reader, and makes it a region the keyboard can scroll. */
    readerLabel?: string;
    /** On a narrow screen, show the reader instead of the list. */
    reading?: boolean;
    /** Off for a page that docks a panel of its own, so an opened Session covers the page instead. */
    dockSession?: boolean;
    /** The reader slot holds something worth the whole page (F). A docked Session registers itself. */
    fullable?: boolean;
  }>(),
  { facts: false, readerLabel: undefined, reading: false, dockSession: true, fullable: false },
);

const dock = useReaderDock();
const full = useReaderFull();
const wide = useMediaQuery("(min-width: 768px)");
watchFullTarget(() => props.fullable);

const row = useTemplateRef<HTMLElement>("row");
const openSearch = inject(openSearchKey, null);

const listShown = computed(() => wide.value || !props.reading);
const readerShown = computed(() => wide.value || props.reading);

function release(): void {
  if (dock.value === row.value) dock.value = null;
}

watch(
  [row, wide, () => props.dockSession],
  () => {
    if (wide.value && props.dockSession) dock.value = row.value;
    else release();
  },
  { flush: "post" },
);

onBeforeUnmount(release);
</script>

<template>
  <div ref="row" :class="['workbench', { 'workbench--full': full && wide }]">
    <div v-if="listShown" class="workbench__list">
      <!-- Opens the command palette, as `/` does: the pages have one search, not one each. -->
      <button
        v-if="openSearch"
        class="workbench__find"
        type="button"
        aria-keyshortcuts="/ Control+K Meta+K"
        @click="openSearch"
      >
        <PhMagnifyingGlass :size="18" aria-hidden="true" />
        <span>{{ t("layout.searchSessionsKnowledgeOrJump") }}</span>
        <span class="workbench__find-key" aria-hidden="true">/</span>
      </button>
      <div v-if="$slots.head" class="workbench__head"><slot name="head" /></div>
      <div class="workbench__body"><slot /></div>
      <div v-if="$slots.foot" class="workbench__foot"><slot name="foot" /></div>
    </div>
    <div
      v-if="readerShown"
      :class="[
        'workbench__reader',
        { 'workbench__reader--split': $slots.side && !facts, 'workbench__reader--facts': $slots.side && facts },
      ]"
    >
      <!-- The columns stand in a box of their own: a container query cannot lay out the container it asks. -->
      <div class="workbench__columns">
        <div
          class="workbench__main"
          :role="readerLabel ? 'region' : undefined"
          :aria-label="readerLabel"
          :tabindex="readerLabel ? 0 : -1"
        >
          <slot name="reader" />
        </div>
        <div v-if="$slots.side" class="workbench__side"><slot name="side" /></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.workbench {
  --workbench-list: 320px;
  --reader-gutter: var(--space-12);
  --dock-panel-width: calc(100% - var(--workbench-list));

  display: flex;
  flex: 1;
  min-height: 0;
}

/* The list leaves the flow rather than the layout, so it keeps its scroll position. */
.workbench--full {
  position: relative;
}

.workbench--full > .workbench__list {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: var(--workbench-list);
  visibility: hidden;
}

.workbench--full > .workbench__reader {
  flex-basis: 100%;
}

.workbench--full > :deep(.ui-side-panel--in-page) {
  flex-basis: 100%;
  max-width: 100%;
}

.workbench__list {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  container: workbench-list / inline-size;
}

.workbench__find {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  height: 40px;
  margin: var(--space-3) var(--space-4) 0;
  padding: 0 var(--space-12) 0 calc(var(--space-3) + 18px + var(--space-2));
  border: 0;
  border-radius: var(--radius);
  background: var(--bg-muted);
  color: var(--fg-muted);
  font-size: var(--text-md);
  text-align: left;
}

.workbench__find:hover {
  color: var(--fg);
}

.workbench__find > svg {
  position: absolute;
  left: var(--space-3);
}

.workbench__find-key {
  position: absolute;
  right: var(--space-3);
  font-size: var(--text-sm);
}

.workbench__find span:not(.workbench__find-key) {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench__head {
  padding: var(--space-3) var(--space-4) var(--space-2);
}

.workbench__head :deep(.page-header__search) {
  display: none;
}

.workbench__head :deep(.page-header h1) {
  display: flex;
  align-items: center;
  min-height: var(--control-height);
  padding-right: 0;
  line-height: 1.3;
}

/* A list's rows take the column's whole width; a scrollbar takes its own when there is one. */
.workbench__body :deep(.virtual-list.virtual-list) {
  scrollbar-gutter: auto;
}

/* What follows the title line starts 8px under it in every list. */
.workbench__head :deep(.page-header) {
  margin-bottom: var(--space-2);
}

/* The project choice is the same box in every list, whatever the project is called. */
.workbench__head :deep(.project-filter) {
  flex: none;
  width: 144px;
}

/* Phones: a one-line header carries the search button itself, so the box above it goes. */
@media (max-width: 767px) {
  .workbench__list:has(.page-header--one-line) > .workbench__find {
    display: none;
  }

  .workbench__head :deep(.page-header--one-line .page-header__search) {
    display: block;
  }
}

/* What scrolls is also what its content is positioned against; see UiSidePanel. */
.workbench__body,
.workbench__reader,
.workbench__main,
.workbench__side {
  position: relative;
}

.workbench__body {
  flex: 1;
  min-height: 0;
  padding: 0 var(--space-2) var(--space-6);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.workbench__body:has(+ .workbench__foot) {
  padding-bottom: 0;
}

/* A row's content, a group's name and the filters above them share one left edge. */
.workbench__body :deep(.ui-box-row) {
  padding-inline: var(--space-2);
}

.workbench__body :deep(.ui-group-label) {
  padding: var(--space-3) var(--space-2) var(--space-1);
  border-top: 0;
  color: var(--fg-muted);
}

.workbench__foot {
  padding: var(--space-2);
}

.workbench__reader {
  flex: 0 0 var(--dock-panel-width);
  min-width: 0;
  overflow-y: auto;
  border-radius: var(--radius-outer) 0 0 var(--radius-outer);
  background: var(--bg-surface);
  container: workbench-reader / inline-size;
}

/* A docked record stands where the reader is. */
.workbench:has(> :deep(.ui-side-panel)) > .workbench__reader {
  display: none;
}

.workbench > :deep(.ui-side-panel--in-page) {
  border-radius: var(--radius-outer) 0 0 var(--radius-outer);
}

.workbench__main,
.workbench__side {
  min-width: 0;
  padding: var(--space-4) var(--space-6) var(--space-8);
  /* The reading area's gutter and measure; UiSidePanel has the same rule for a docked record. */
  --area-inset: max(var(--reader-gutter), (100cqw - var(--reader-measure, 640px)) / 2);
  --column-inset: var(--area-inset);
  padding-inline: var(--area-inset) var(--column-inset);
}

.workbench__side {
  padding-top: 0;
}

/* The width where a docked UiSidePanel splits too. */
@container workbench-reader (min-width: 900px) {
  .workbench__main,
  .workbench__side {
    --area-inset: max(var(--reader-gutter), (100cqw - var(--reader-measure, 864px)) / 2);
  }

  .workbench__reader--split > .workbench__columns > .workbench__side {
    padding-left: 0;
  }

  .workbench__reader--split > .workbench__columns > * {
    --area-inset: var(--reader-gutter);
    --column-inset: var(--reader-gutter);
  }

  /* The text up to 800px, 48px, then a third of the reading area. */
  .workbench__reader--split > .workbench__columns {
    --side-width: clamp(300px, (100cqw - 2 * var(--reader-gutter)) * 0.36, 520px);
    display: grid;
    justify-content: center;
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns:
      minmax(0, calc(800px + var(--reader-gutter) + var(--space-12)))
      calc(var(--side-width) + var(--reader-gutter));
    height: 100%;
  }

  .workbench__reader--split > .workbench__columns > .workbench__main {
    --column-inset: var(--space-12);
  }

  .workbench__reader--split > .workbench__columns > * {
    padding-top: var(--space-4);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}

/*
 * A column of facts stands at the right gutter, under the toolbar, and scrolls on its own; the text keeps clear of it
 * by the design's 48px, and stops at its measure once there is more room than that.
 */
@container workbench-reader (min-width: 900px) {
  .workbench__reader--facts > .workbench__columns {
    position: relative;
    height: 100%;
  }

  .workbench__reader--facts > .workbench__columns > .workbench__main {
    --column-inset: max(var(--area-inset) + 176px + var(--space-12), 100cqw - var(--reader-gutter) - 800px);
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .workbench__reader--facts > .workbench__columns > .workbench__side {
    position: absolute;
    top: calc(var(--space-12) + var(--space-2));
    right: 0;
    bottom: 0;
    width: calc(176px + var(--reader-gutter) + var(--space-1));
    padding: calc(var(--space-4) + var(--space-1)) calc(var(--reader-gutter) + var(--space-1)) var(--space-8) 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}

/* Wide enough for the design's full column, the text stops moving in towards the middle. */
@container workbench-reader (min-width: 1100px) {
  .workbench__main,
  .workbench__side {
    --area-inset: max(var(--reader-gutter), (100cqw - var(--reader-measure, 1312px)) / 2);
  }
}

/*
 * A reading toolbar does not follow the text in: it starts at the gutter, and its last button stands 16px from the
 * reading area's edge, as approved.
 */
@media (min-width: 768px) {
  .workbench__main :deep([data-reader-bar]),
  .workbench__side :deep([data-reader-bar]) {
    margin-inline: calc(var(--reader-gutter) - var(--area-inset)) calc(var(--space-4) - var(--column-inset));
    padding-inline-end: 0;
  }
}

@media (max-width: 1279px) {
  .workbench {
    --reader-gutter: var(--space-8);
  }
}

@media (min-width: 1012px) {
  .workbench {
    --workbench-list: 360px;
  }
}

@media (min-width: 1280px) {
  .workbench {
    --workbench-list: 400px;
  }
}

@media (min-width: 1600px) {
  .workbench {
    --workbench-list: clamp(400px, 24vw, 520px);
  }
}

@media (max-width: 767px) {
  .workbench {
    --reader-gutter: var(--space-4);
  }

  .workbench__reader {
    flex: 1 1 0;
    border-radius: 0;
  }
}
</style>
