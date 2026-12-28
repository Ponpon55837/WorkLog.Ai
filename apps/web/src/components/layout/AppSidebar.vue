<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { PhArrowsClockwise, PhDotsThreeCircle, PhGearSix, PhMagnifyingGlass } from "@phosphor-icons/vue";
import UiActionMenu from "../ui/UiActionMenu.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import type { SelectOption } from "../ui/types";
import { manageRouteNames, navItems, navTarget, type NavItem } from "./navigation";
import { t, type MessageKey } from "../../i18n";

const props = withDefaults(
  defineProps<{
    /** Badges: what waits under Work history (open items) and under Work knowledge (decisions and candidates). */
    counts?: Partial<Record<string, number>>;
    refreshing?: boolean;
    /** What has gone wrong; marks Manage, which is otherwise unmarked. */
    trouble?: string;
  }>(),
  { counts: () => ({}) },
);
const emit = defineEmits<{ search: []; refresh: [] }>();

const PRIMARY: readonly { name: string; label: MessageKey }[] = [
  { name: "dashboard", label: "nav.today" },
  { name: "sessions", label: "nav.history" },
  { name: "knowledge", label: "nav.knowledge" },
  { name: "graph", label: "nav.workGraph" },
  { name: "reports", label: "nav.reports" },
];
// What only the wide navigation shows as its own entry, so a narrow one reaches it through "More".
const OVERFLOW = ["outstanding", "graph", "reports", ...manageRouteNames];
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
// Announced through aria-keyshortcuts so the hint in the tooltip can stay out of the accessible name.
const searchShortcut = isMac ? "Meta+K" : "Control+K";

const route = useRoute();
const router = useRouter();

const primary = computed(() =>
  PRIMARY.map(({ name, label }) => {
    const item = navItem(name);
    const active = route.name === name;
    // The history clock has no filled form that stays readable, so it thickens instead.
    const weight = !active ? "regular" : name === "sessions" ? "bold" : "fill";
    return { ...item, shortLabel: t(label), active, weight };
  }),
);
const manageItems = computed(() => manageRouteNames.map(menuItem));
const moreItems = computed<SelectOption<string>[]>(() => [
  ...OVERFLOW.map(menuItem),
  { value: "refresh", label: t("common.refresh"), icon: PhArrowsClockwise },
]);
const managing = computed(() => manageRouteNames.includes(String(route.name)));
const overflowing = computed(() => managing.value || route.name === "graph" || route.name === "reports");

function navItem(name: string): NavItem {
  return navItems.find((item) => item.name === name)!;
}

function menuItem(name: string): SelectOption<string> {
  const { label, icon } = navItem(name);
  return { value: name, label, icon };
}

function choose(value: string): void {
  if (value === "refresh") emit("refresh");
  else void router.push(navTarget(navItem(value)));
}
</script>

<template>
  <nav class="app-sidebar" :aria-label="t('layout.mainMenu')">
    <button
      class="app-sidebar__search"
      type="button"
      :aria-keyshortcuts="searchShortcut"
      :aria-label="t('layout.searchSessionsKnowledgeOrJump')"
      :title="`${t('layout.searchSessionsKnowledgeOrJump')} (${isMac ? '⌘' : 'Ctrl'} K)`"
      @click="emit('search')"
    >
      <PhMagnifyingGlass :size="24" weight="regular" aria-hidden="true" />
    </button>
    <RouterLink
      v-for="item in primary"
      :key="item.name"
      :to="navTarget(item)"
      :data-testid="`nav-${item.name}`"
      :title="
        item.name === 'knowledge' && props.counts[item.name]
          ? t('layout.knowledgeCounted', { count: props.counts[item.name]! })
          : item.label
      "
      :class="[
        'app-sidebar__item',
        { 'is-active': item.active, 'app-sidebar__item--wide': item.name === 'graph' || item.name === 'reports' },
      ]"
      :aria-current="item.active ? 'page' : undefined"
    >
      <component :is="item.icon" :size="24" :weight="item.weight" aria-hidden="true" />
      <span class="app-sidebar__label">{{ item.shortLabel }}</span>
      <UiCounter
        v-if="props.counts[item.name]"
        :class="['app-sidebar__counter', { 'app-sidebar__counter--long': props.counts[item.name]! > 99 }]"
        :count="props.counts[item.name]!"
        tone="attention"
      />
    </RouterLink>
    <div class="app-sidebar__refresh">
      <UiIconButton
        :icon="PhArrowsClockwise"
        :label="t('common.refresh')"
        :loading="refreshing"
        @click="emit('refresh')"
      />
    </div>
    <div class="app-sidebar__menu app-sidebar__menu--manage">
      <UiActionMenu
        :label="t('nav.manage')"
        :header="t('layout.policyGateEnabled')"
        :note="`${t('layout.projectsYouHaveNotExplicitly')} ${t('layout.everyHandoffGitOrSource')} ${t('layout.localFirst')}：${t('layout.dataStaysInLocalSqlite')}`"
        :items="manageItems"
        :icon="PhGearSix"
        :icon-weight="managing ? 'fill' : 'regular'"
        :current="managing"
        :status="trouble || undefined"
        variant="nav"
        @select="choose"
      />
    </div>
    <div class="app-sidebar__menu app-sidebar__menu--more">
      <UiActionMenu
        :label="t('nav.more')"
        :items="moreItems"
        :icon="PhDotsThreeCircle"
        :icon-weight="overflowing ? 'fill' : 'regular'"
        :current="overflowing"
        variant="nav"
        @select="choose"
      />
    </div>
  </nav>
</template>

<style scoped>
.app-sidebar {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  gap: var(--space-1);
  /* As wide as its longest word asks for. */
  width: max-content;
  min-width: var(--sidebar-rail-width);
  padding: var(--space-3) var(--space-2);
  background: var(--bg-canvas);
  overflow-y: auto;
}

.app-sidebar__search,
.app-sidebar__item,
.app-sidebar :deep(.ui-action-menu__trigger--nav) {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  width: 100%;
  height: auto;
  min-height: 56px;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
  text-decoration: none;
  transition:
    background-color var(--duration-instant) ease-out,
    color var(--duration-instant) ease-out;
}

.app-sidebar__search:hover,
.app-sidebar__item:hover,
.app-sidebar :deep(.ui-action-menu__trigger--nav:hover),
.app-sidebar :deep(.ui-action-menu__trigger--nav.is-open) {
  background: var(--bg-muted);
  color: var(--fg);
  text-decoration: none;
}

/* English words are wider than the square: they make it wider and keep off its edges. */
.app-sidebar__item:lang(en) {
  padding-inline: var(--space-1);
}

.app-sidebar__item.is-active,
.app-sidebar :deep(.ui-action-menu__trigger--nav.is-current) {
  background: var(--accent-soft);
  color: var(--accent);
}

.app-sidebar :deep(.ui-action-menu__trigger--nav svg) {
  color: inherit;
}

.app-sidebar__counter {
  position: absolute;
  top: 2px;
  left: calc(50% + 6px);
}

/* Three digits reach the rail's edge: they end there instead of beside the icon. */
.app-sidebar__counter--long {
  right: calc(-1 * var(--space-1));
  left: auto;
}

.app-sidebar__refresh {
  display: flex;
  justify-content: center;
  margin-top: auto;
}

.app-sidebar__menu--more {
  display: none;
}

@media (min-width: 768px) and (max-width: 1279px) {
  .app-sidebar {
    flex-direction: row;
    align-items: center;
    width: auto;
    min-width: 0;
    height: var(--shell-top-height);
    padding: var(--space-2);
  }

  .app-sidebar__search,
  .app-sidebar__item,
  .app-sidebar :deep(.ui-action-menu__trigger--nav) {
    flex-direction: row;
    gap: var(--space-2);
    width: auto;
    min-height: 40px;
    /* The row fits a tablet, and has the full room of the wide window from 1200px on. */
    padding: 0 clamp(0px, 1vw, var(--space-3));
    font-size: var(--text-md);
  }

  .app-sidebar__counter {
    position: static;
  }

  .app-sidebar__refresh {
    margin-top: 0;
    margin-left: auto;
  }
}

@media (max-width: 767px) {
  .app-sidebar {
    order: 1;
    flex-direction: row;
    width: auto;
    min-width: 0;
    height: var(--shell-bottom-height);
    padding: var(--space-1) var(--space-2) max(var(--space-1), env(safe-area-inset-bottom));
    border-top: 1px solid var(--border-muted);
  }

  .app-sidebar__item,
  .app-sidebar__menu--more {
    flex: 1 1 0;
    min-width: 0;
  }

  .app-sidebar__menu--more {
    display: block;
  }

  .app-sidebar__search,
  .app-sidebar__item--wide,
  .app-sidebar__refresh,
  .app-sidebar__menu--manage {
    display: none;
  }
}
</style>
