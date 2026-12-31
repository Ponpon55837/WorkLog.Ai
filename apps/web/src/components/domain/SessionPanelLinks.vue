<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhLinkBreak, PhPlus, PhProhibit } from "@phosphor-icons/vue";
import type { SessionDetail, WorkSessionRecord } from "@work-intelligence/core";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatRelative } from "../../utils/format";
import { sessionLinkDirectionLabels } from "../../utils/labels";
import { listCount } from "../../utils/list-count";
import { markedName } from "../../utils/record-mark";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";
import VirtualList from "../VirtualList.vue";
import RelatedWorkBox from "./RelatedWorkBox.vue";
import { t } from "../../i18n";

/** The Sessions a record is connected to, and the ones that may be. */
const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{
  addLink: [session: WorkSessionRecord];
  removeLink: [sessionId: string, relatedSessionId: string, title: string];
}>();

const route = useRoute();
const sessionsStore = useSessionsStore();
const { selectedLinks, linksTotal, linksHaveMore, linksCheckedNothing, linksLoading, linksError } =
  storeToRefs(sessionsStore);
const list = useTemplateRef<{ focusItem(index: number): Promise<void> }>("list");
const newRows = useFirstNewRow(
  () => selectedLinks.value.map((link) => link.sessionId),
  (id) => void list.value?.focusItem(selectedLinks.value.findIndex((link) => link.sessionId === id)),
);

const session = computed(() => props.detail.session);
const listed = computed(() =>
  listCount({ listed: selectedLinks.value.length, total: linksTotal.value, complete: !linksHaveMore.value }),
);

function loadMore(): void {
  newRows.expect();
  void sessionsStore.loadMoreLinks();
}
</script>

<template>
  <UiDisclosure flat heading :title="t('session.linkedSessions')" :count="listed.count" data-testid="session-links">
    <VirtualList
      ref="list"
      :items="selectedLinks"
      :enabled="selectedLinks.length > 4"
      :estimate-item-height="80"
      max-height="min(38vh, 360px)"
      :label="t('session.linkedSessionsList')"
    >
      <template #default="{ item: link }">
        <div class="session-panel__item">
          <div class="session-panel__item-head">
            <UiLabel :tone="link.relation === 'related' ? 'neutral' : 'accent'">{{
              sessionLinkDirectionLabels[link.relation]
            }}</UiLabel><UiLabel v-if="link.voided" tone="danger" :icon="PhProhibit">{{
              t("session.voidedLabel")
            }}</UiLabel
            ><time :title="formatDate(link.completedAt)">{{ formatRelative(link.completedAt) }}</time>
            <UiIconButton
              class="session-panel__item-action"
              :icon="PhLinkBreak"
              :label="t('session.removeLink')"
              size="sm"
              @click="
                emit('removeLink', session.id, link.sessionId, markedName(link.title, { time: link.completedAt }))
              "
            />
          </div>
          <RouterLink class="session-panel__link" :to="{ query: { ...route.query, session: link.sessionId } }">{{
            link.title
          }}</RouterLink>
        </div>
      </template>
    </VirtualList>
    <UiFlash v-if="linksError" tone="danger">{{ linksError }}</UiFlash>
    <span v-if="linksCheckedNothing" class="session-panel__checked" data-testid="session-links-checked-nothing">{{
      t("common.checkedRowsHeldNothing")
    }}</span>
    <UiLoadMore
      v-if="linksHaveMore"
      name="session-links"
      :shown="selectedLinks.length"
      :total="listed.count"
      :has-more="linksHaveMore"
      :loading="linksLoading"
      @more="loadMore"
    />
    <div class="session-panel__item session-panel__item--action">
      <UiButton size="sm" :icon="PhPlus" @click="emit('addLink', session)">{{ t("session.addLink") }}</UiButton>
    </div>
  </UiDisclosure>
  <RelatedWorkBox
    v-if="!session.voided && detail.project.status === 'tracked'"
    :key="session.id"
    :session-id="session.id"
  />
</template>

<style scoped>
.session-panel__item {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}

.session-panel__item:first-child {
  border-top: 0;
}

.session-panel__item-head {
  font-variant-numeric: tabular-nums;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.session-panel__item-action {
  margin-left: auto;
}

.session-panel__link {
  color: var(--fg);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.session-panel__link:hover {
  color: var(--accent);
}

.session-panel__checked {
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-sm);
}

.session-panel__item--action {
  justify-items: start;
}
</style>
