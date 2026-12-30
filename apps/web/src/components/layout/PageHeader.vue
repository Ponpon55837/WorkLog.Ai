<script setup lang="ts">
import { computed, inject } from "vue";
import { useRoute } from "vue-router";
import { PhMagnifyingGlass } from "@phosphor-icons/vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { openSearchKey } from "./navigation";
import { t } from "../../i18n";

const props = defineProps<{
  title?: string;
  description?: string;
  /** A narrow list column: the title, its actions and the search button share one line, phones included. */
  oneLine?: boolean;
}>();
const route = useRoute();
const openSearch = inject(openSearchKey, null);
const resolvedTitle = computed(() => props.title ?? (route.meta.title ? t(route.meta.title) : ""));
</script>

<template>
  <header :class="['page-header', { 'page-header--one-line': oneLine }]">
    <div class="page-header__copy">
      <h1>{{ resolvedTitle }}</h1>
      <p v-if="description || $slots.description" class="page-header__description" :title="description">
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div v-if="openSearch" class="page-header__search">
      <UiIconButton :icon="PhMagnifyingGlass" :label="t('layout.searchSessionsKnowledgeOrJump')" @click="openSearch" />
    </div>
    <div v-if="$slots.actions" class="page-header__actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
/* When the actions leave the title less than 360px, they wrap below instead of hiding the description. */
.page-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-4);
  min-height: 32px;
  margin-bottom: var(--space-3);
}

.page-header__copy {
  display: flex;
  flex: 1 1 360px;
  align-items: baseline;
  gap: var(--space-1) var(--space-3);
  min-width: 0;
}

.page-header h1 {
  flex: none;
  color: var(--fg);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
}

/* One line: the full text stays available on hover instead of pushing the data down. */
.page-header__description {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.page-header__actions {
  display: flex;
  flex: 0 1 auto;
  flex-wrap: wrap;
  max-width: 100%;
  align-items: center;
  gap: var(--space-2);
}

.page-header__search {
  display: none;
}

.page-header--one-line {
  flex-wrap: nowrap;
}

/* Centered, as agreed: a shared baseline moves the smaller text by the fonts of each computer. */
.page-header--one-line .page-header__copy {
  flex: 1 1 0;
  align-items: center;
}

.page-header--one-line .page-header__actions {
  flex: 0 1 auto;
}

/* Below the width where the navigation becomes a bottom bar, search sits at the top of the page. */
@media (max-width: 767px) {
  .page-header {
    position: relative;
  }

  .page-header__search {
    position: absolute;
    top: 0;
    right: 0;
    display: block;
  }

  .page-header h1 {
    padding-right: var(--space-8);
  }

  .page-header__actions {
    flex: 1 1 100%;
  }
}

/*
 * Phones: give the description its own line. It
 * stays one line so a longer description (a custom report range) never pushes the controls below it.
 */
@media (max-width: 639px) {
  .page-header__copy {
    flex-wrap: wrap;
    row-gap: 0;
  }

  .page-header__description {
    flex-basis: 100%;
  }

  /* Actions take their own full row so their controls keep a stable width. */
  .page-header__actions {
    flex: 1 1 100%;
  }
}

/* Last, so it wins over the phone rules above. */
@media (max-width: 767px) {
  .page-header--one-line .page-header__search {
    position: static;
    order: 1;
  }

  .page-header--one-line h1 {
    padding-right: 0;
  }
}
</style>
