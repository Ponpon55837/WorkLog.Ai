<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  PhArticle,
  PhBookOpen,
  PhArrowElbowDownLeft,
  PhTranslate,
  PhMagnifyingGlass,
  PhClockCounterClockwise,
} from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import {
  foldForSearch,
  knowledgePageHeadingKey,
  type KnowledgePageSearchItem,
  type KnowledgePageSearchSection,
} from "@work-intelligence/core";
import StatusLabel from "./StatusLabel.vue";
import { navItems, navTarget } from "../layout/navigation";
import type { IconComponent } from "../ui/types";
import { useBackdropClose } from "../../composables/useBackdropClose";
import { useFocusTrap } from "../../composables/useFocusTrap";
import { router } from "../../router";
import { useCommandPaletteStore } from "../../stores/command-palette";
import { useDesktopLanguageStore } from "../../stores/desktop-language";
import { useKnowledgePagesStore } from "../../stores/knowledge-pages";
import { usePreferencesStore } from "../../stores/preferences";
import { useSessionsStore } from "../../stores/sessions";
import { formatRelative } from "../../utils/format";
import { knowledgePageTitle } from "../../utils/knowledge-page-words";
import { knowledgeRoute } from "../../utils/knowledge-route";
import { knowledgeTrustVisual } from "../../utils/status";
import { TEXT_LIMITS } from "../../utils/text-limits";
import { LOCALE_OPTIONS, t } from "../../i18n";

type PaletteItem = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  /** The item has a source to check. */
  needsReview?: boolean;
  /** What of it is not listed. */
  more?: string;
  icon: IconComponent;
  run: () => void;
};

const open = defineModel<boolean>("open", { required: true });

const paletteStore = useCommandPaletteStore();
const {
  sessions,
  sessionsFailed,
  knowledge,
  knowledgeFailed,
  knowledgePages,
  moreKnowledgePages,
  unreadableKnowledgePages,
  knowledgePagesPartial,
  knowledgePagesFailed,
  searchingKnowledgePages,
  resultsTerm,
  searching,
} = storeToRefs(paletteStore);
const { locale } = storeToRefs(usePreferencesStore());
const { changeLocale } = useDesktopLanguageStore();
const backdropListeners = useBackdropClose(close);

const query = ref("");
/** The row chosen with the arrows or the mouse, or empty while none was. */
const activeId = ref("");
const dialog = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
let timer: number | undefined;
/** Where the selected row was last seen: the arrows go on from there once it is gone. */
let lastIndex = 0;

useFocusTrap(dialog, open, { onEscape: () => (open.value = false) });

/** The term Session and Knowledge search is for, or empty while the input is too short to search. */
const remoteTerm = computed(() => (query.value.trim().length >= 2 ? query.value.trim() : ""));
// Results of an earlier term must not be on screen: Enter and a click act on whatever is listed.
const remoteReady = computed(() => remoteTerm.value !== "" && remoteTerm.value === resultsTerm.value);
const remotePending = computed(() => remoteTerm.value !== "" && (!remoteReady.value || searching.value));
// Said once the other two are on screen; until then the general searching line covers all of it.
const pagesPending = computed(() => !remotePending.value && remoteReady.value && searchingKnowledgePages.value);
// What a source could not search. Only with none of these, and nothing listed, does no item match.
const notices = computed(() => {
  if (!remoteReady.value) return [];
  const failed = (source: string) => t("palette.sourceFailed", { source });
  return [
    ...(sessionsFailed.value ? [failed("Session")] : []),
    ...(knowledgeFailed.value ? [failed("Knowledge")] : []),
    ...(knowledgePagesFailed.value ? [failed(t("common.knowledgePages"))] : []),
    ...(moreKnowledgePages.value ? [t("palette.moreKnowledgePages", { count: moreKnowledgePages.value })] : []),
    ...(unreadableKnowledgePages.value ? [t("unreadable.pages", { count: unreadableKnowledgePages.value })] : []),
    ...(knowledgePagesPartial.value ? [t("palette.knowledgePagesPartial")] : []),
  ];
});
const items = computed<PaletteItem[]>(() => {
  const term = foldForSearch(query.value.trim());
  const pages = navItems
    .filter((item) => !term || foldForSearch(item.label).includes(term) || item.name.includes(term))
    .map((item) => ({
      id: `page-${item.name}`,
      group: t("palette.pages"),
      label: item.label,
      hint: item.shortcut,
      icon: item.icon,
      run: () => void router.push(navTarget(item)),
    }));
  // Matched by their label in either language plus a few keywords, so "language" or "語言" finds them.
  const preferences = [
    ...LOCALE_OPTIONS.filter((option) => option.value !== locale.value).map((option) => ({
      id: `pref-locale-${option.value}`,
      label: t("palette.language", { language: option.label }),
      keywords: "language locale english chinese",
      icon: PhTranslate,
      run: () => void changeLocale(option.value),
    })),
  ]
    .filter((item) => !term || foldForSearch(`${item.label} ${item.keywords}`).includes(term))
    .map(({ keywords: _keywords, ...item }) => ({ ...item, group: t("palette.preferences") }));
  const sessionItems = (remoteReady.value ? sessions.value : []).map((session) => ({
    id: `session-${session.id}`,
    group: "Sessions",
    label: session.title,
    hint: `${session.projectName ?? ""} · ${formatRelative(session.completedAt)}`,
    icon: PhClockCounterClockwise,
    run: () => void useSessionsStore().openSessionDetail(session.id),
  }));
  const knowledgeItems = (remoteReady.value ? knowledge.value : []).map((item) => ({
    id: `knowledge-${item.id}`,
    group: "Knowledge",
    label: item.title,
    hint: item.projectName,
    icon: PhBookOpen,
    run: () => void router.push(knowledgeRoute(item.projectId, item.id)),
  }));
  const pageItems = (remoteReady.value ? knowledgePages.value : []).flatMap(knowledgePageItems);
  return [...pages, ...preferences, ...sessionItems, ...knowledgeItems, ...pageItems];
});
// The selection is an item, not a position: results arriving around it do not move it. A chosen row that is gone
// leaves none selected (-1), as Enter must not open what nobody chose.
const activeIndex = computed(() => (activeId.value ? items.value.findIndex((item) => item.id === activeId.value) : 0));
const activeItem = computed(() => items.value[activeIndex.value]);

function close(): void {
  open.value = false;
}

function openKnowledgePage(page: KnowledgePageSearchItem, section?: KnowledgePageSearchSection): void {
  useKnowledgePagesStore().openFromSearch(page.pageId, section && { ...section, version: page.version });
  // The project too, or the filter the page list has now could hide the page.
  void router.push({
    name: "knowledge",
    params: { tab: "pages" },
    query: { project: page.projectId, knowledgePage: page.pageId },
  });
}

/**
 * What a section's row is known by while the page changes: its heading when the page has it once, as
 * `locateKnowledgePageSection` finds it again, else its place in this version of the page alone.
 */
function sectionKey(page: KnowledgePageSearchItem, section: KnowledgePageSearchSection): string {
  return section.headingUnique
    ? `heading-${encodeURIComponent(knowledgePageHeadingKey(section.heading))}`
    : `v${page.version}-${section.index}`;
}

/** One row for the page when its title matched, then one for each listed section. The first row says what the page needs. */
function knowledgePageItems(page: KnowledgePageSearchItem): PaletteItem[] {
  const group = t("common.knowledgePages");
  const id = `knowledge-page-${page.pageId}`;
  const title = knowledgePageTitle(page.title);
  const titleRow = { id, group, label: title, hint: page.projectName, icon: PhArticle };
  const rows: PaletteItem[] = [
    ...(page.titleMatched ? [{ ...titleRow, run: () => openKnowledgePage(page) }] : []),
    ...page.sections.map((section) => ({
      id: `${id}-${sectionKey(page, section)}`,
      group,
      label: `${title} › ${section.heading}`,
      hint: `${page.projectName} · ${section.excerpt}`,
      icon: PhArticle,
      run: () => openKnowledgePage(page, section),
    })),
  ];
  const more = page.moreSections ? t("palette.moreSections", { count: page.moreSections }) : undefined;
  return rows.map((row, index) => ({
    ...row,
    needsReview: index === 0 && page.needsReview,
    more: index === rows.length - 1 ? more : undefined,
  }));
}

function isGroupStart(index: number): boolean {
  return index === 0 || items.value[index - 1]?.group !== items.value[index]?.group;
}

function choose(item: PaletteItem | undefined): void {
  if (!item) {
    return;
  }
  close();
  item.run();
}

function select(index: number): void {
  const item = items.value[Math.max(0, Math.min(index, items.value.length - 1))];
  if (item) activeId.value = item.id;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    select(activeIndex.value < 0 ? lastIndex : activeIndex.value + 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    select((activeIndex.value < 0 ? lastIndex : activeIndex.value) - 1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    choose(activeItem.value);
  }
}

watch(
  activeIndex,
  (index) => {
    if (index >= 0) lastIndex = index;
  },
  { flush: "sync" },
);

watch(query, (term) => {
  activeId.value = "";
  window.clearTimeout(timer);
  timer = window.setTimeout(() => paletteStore.setSearchTerm(term), 200);
});

// Immediate: the palette can mount already open (AppOverlays loads lazily, and a language switch re-keys it), and the
// store must still learn it is open or Session and Knowledge search never runs.
watch(
  open,
  async (value) => {
    paletteStore.setOpen(value);
    if (value) {
      query.value = "";
      activeId.value = "";
      await nextTick();
      input.value?.focus();
    }
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="palette__backdrop" data-pressable v-on="backdropListeners">
      <div ref="dialog" class="palette" role="dialog" aria-modal="true" :aria-label="t('common.searchOrJumpToA')">
        <label class="palette__search">
          <PhMagnifyingGlass :size="18" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            type="text"
            :maxlength="TEXT_LIMITS.searchMenu"
            :placeholder="t('palette.searchSessionsKnowledgeOrPages')"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            :aria-activedescendant="activeItem ? `palette-${activeItem.id}` : undefined"
            @keydown="onKeydown"
          />
        </label>
        <!-- A listbox may only own options, so the empty message sits beside it and the empty list is hidden. -->
        <ul v-show="items.length > 0" id="palette-results" class="palette__results" role="listbox">
          <template v-for="(item, index) in items" :key="item.id">
            <li v-if="isGroupStart(index)" class="palette__group" role="presentation">{{ item.group }}</li>
            <li
              :id="`palette-${item.id}`"
              role="option"
              :aria-selected="index === activeIndex"
              :class="['palette__item', { 'is-active': index === activeIndex }]"
              @mousemove="activeId = item.id"
              @click="choose(item)"
            >
              <component :is="item.icon" :size="18" aria-hidden="true" />
              <span class="palette__label">{{ item.label }}</span>
              <StatusLabel
                v-if="item.needsReview"
                class="palette__mark"
                :status="knowledgeTrustVisual.needsReview"
                :text="t('knowledge.sourcesNeedChecking')"
              />
              <span v-if="item.hint" class="palette__hint">{{ item.hint }}</span>
              <span v-if="item.more" class="palette__more">{{ item.more }}</span>
              <PhArrowElbowDownLeft v-if="index === activeIndex" :size="16" class="palette__enter" aria-hidden="true" />
            </li>
          </template>
        </ul>
        <p
          v-if="items.length === 0 && !remotePending && !pagesPending && !notices.length"
          class="palette__empty"
          role="status"
        >
          {{ t("palette.noMatchingItems") }}
        </p>
        <p v-if="remotePending" class="palette__searching" role="status">{{ t("palette.searching") }}</p>
        <p v-if="pagesPending" class="palette__searching" role="status">{{ t("palette.searchingKnowledgePages") }}</p>
        <p v-for="notice in notices" :key="notice" class="palette__searching" role="status">{{ notice }}</p>
        <div class="palette__footer">
          <kbd>↑</kbd><kbd>↓</kbd> {{ t("palette.select") }} <kbd>Enter</kbd> {{ t("palette.open") }} <kbd>Esc</kbd>
          {{ t("common.close") }}
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.palette__backdrop {
  animation: wi-fade-in var(--duration-fast) var(--ease-out);
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  justify-content: center;
  padding: 12vh var(--space-4) var(--space-4);
  background: var(--bg-overlay);
}

.palette {
  animation: wi-pop-in var(--duration-base) var(--ease-out);
  transform-origin: top center;
  display: flex;
  flex-direction: column;
  width: min(640px, 100%);
  max-height: 70vh;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-outer);
  background: var(--bg-surface);
  box-shadow: var(--shadow-popover);
}

.palette__search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-4);
  border-bottom: 1px solid var(--border-muted);
  color: var(--fg-muted);
}

.palette__search input {
  flex: 1;
  height: 48px;
  border: 0;
  outline: 0;
  background: none;
  color: var(--fg);
  font-size: var(--text-lg);
}

.palette__results {
  flex: 1;
  margin: 0;
  padding: var(--space-2);
  overflow-y: auto;
  list-style: none;
}

.palette__group {
  padding: var(--space-2) var(--space-2) var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-weight: 600;
}

.palette__item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
  border-radius: var(--radius);
  color: var(--fg);
  cursor: pointer;
}

.palette__item > svg {
  color: var(--fg-muted);
}

.palette__item.is-active {
  background: var(--bg-muted);
}

.palette__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette__hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette__mark,
.palette__more {
  flex: none;
}

.palette__more {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.palette__enter {
  margin-left: auto;
}

.palette__empty {
  flex: 1;
  margin: 0;
  padding: var(--space-6);
  color: var(--fg-muted);
  text-align: center;
}

.palette__searching {
  margin: 0;
  padding: var(--space-2) var(--space-4);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.palette__footer {
  margin-top: auto;
  padding: var(--space-2) var(--space-4);
  border-top: 1px solid var(--border-muted);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

kbd {
  margin-right: 2px;
}

/* No room beside the title: what was found goes under it. */
@media (max-width: 767px) {
  .palette__item {
    flex-wrap: wrap;
  }

  .palette__hint {
    flex-basis: 100%;
  }
}
</style>
