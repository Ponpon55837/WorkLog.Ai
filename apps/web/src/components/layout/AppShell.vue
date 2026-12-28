<script setup lang="ts">
import { provide, ref, watch } from "vue";
import { useRoute } from "vue-router";
import UiConfirmHost from "../ui/UiConfirmHost.vue";
import UiToastHost from "../ui/UiToastHost.vue";
import AppSidebar from "./AppSidebar.vue";
import ShellKeyHints from "./ShellKeyHints.vue";
import { openSearchKey } from "./navigation";
import { useNavigationProgress } from "../../composables/useNavigationProgress";
import { useReaderFullKeys } from "../../composables/useShellKeys";
import { t } from "../../i18n";

defineProps<{
  refreshing?: boolean;
  counts?: Partial<Record<string, number>>;
  trouble?: string;
}>();
const emit = defineEmits<{ refresh: []; search: [] }>();

const route = useRoute();
const navigating = useNavigationProgress();
useReaderFullKeys();

const main = ref<HTMLElement | null>(null);

provide(openSearchKey, () => emit("search"));

// <main> is the scroll container, so router scrollBehavior (window) cannot reset it. A path change starts at the top;
// query-only changes keep position.
watch(
  () => route.path,
  () => main.value?.scrollTo({ top: 0 }),
);
</script>

<template>
  <div class="app-shell">
    <a class="skip-link" href="#main">{{ t("layout.skipToMainContent") }}</a>
    <!-- Indeterminate bar while a page loads or everything refreshes; it waits a moment so fast loads never flash it. -->
    <div
      v-if="navigating || refreshing"
      class="app-shell__progress"
      role="progressbar"
      :aria-label="t('common.loading')"
    >
      <span></span>
    </div>
    <div class="app-shell__frame">
      <AppSidebar
        :counts="counts"
        :refreshing="refreshing"
        :trouble="trouble"
        @search="emit('search')"
        @refresh="emit('refresh')"
      />
      <main id="main" ref="main" class="app-shell__main" tabindex="-1">
        <div class="app-shell__content">
          <slot />
        </div>
      </main>
    </div>
    <ShellKeyHints />
    <slot name="overlays" />
    <UiConfirmHost />
    <UiToastHost />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
}

.app-shell__frame {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.app-shell__progress {
  position: fixed;
  top: 0;
  right: 0;
  left: 0;
  z-index: 90;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  animation: wi-fade-in var(--duration-fast) var(--ease-out) 150ms both;
}

.app-shell__progress span {
  display: block;
  width: 40%;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--accent);
  animation: wi-progress 1.1s var(--ease-standard) infinite;
}

.app-shell__main:focus {
  outline: none;
}

.app-shell__main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

/* A page of columns never scrolls here, so it keeps no room for this scrollbar and reaches the window's edge. */
.app-shell__main:has(.workbench) {
  scrollbar-gutter: auto;
}

.app-shell__content {
  padding: var(--space-6) var(--space-8) var(--space-16);
}

.app-shell__content:has(.virtual-list-fit-viewport-to-panel-shared-fill) {
  padding-bottom: var(--space-6);
}

@media (min-width: 1280px) {
  .app-shell__frame {
    flex-direction: row;
  }
}

@media (max-width: 959px) {
  .app-shell__content {
    padding: var(--space-6) var(--space-6) var(--space-12);
  }
}

@media (max-width: 639px) {
  .app-shell__content {
    padding: var(--space-4) var(--space-4) var(--space-12);
  }
}

/* A page whose list column has the search box does not offer it in the navigation as well. */
.app-shell:has(.workbench__find) :deep(.app-sidebar__search) {
  display: none;
}

/* A Workbench page fills the window and its columns scroll, not the page. */
.app-shell__content:has(.workbench) {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0;
}

.app-shell__content:has(.workbench) :deep(.page-view) {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
</style>
