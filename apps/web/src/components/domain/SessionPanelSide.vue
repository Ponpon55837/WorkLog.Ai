<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useRoute } from "vue-router";
import { PhGitDiff, PhLinkBreak, PhLinkSimple, PhPlus, PhProhibit } from "@phosphor-icons/vue";
import type { SessionDetail, WorkSessionRecord } from "@work-intelligence/core";
import { useSessionsStore } from "../../stores/sessions";
import { formatDate, formatRelative } from "../../utils/format";
import { sessionLinkDirectionLabels } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import VirtualList from "../VirtualList.vue";
import ChangedFileList from "./ChangedFileList.vue";
import SessionPanelFacts from "./SessionPanelFacts.vue";
import { t } from "../../i18n";

/** The column beside a record: its facts, the files it changed and the Sessions linked to it. */
const props = defineProps<{ detail: SessionDetail }>();
const emit = defineEmits<{
  addLink: [session: WorkSessionRecord];
  removeLink: [sessionId: string, relatedSessionId: string, title: string];
}>();

const route = useRoute();
const sessionsStore = useSessionsStore();
const { selectedLinks, linksHaveMore, linksCheckedNothing, linksLoading, linksError } = storeToRefs(sessionsStore);

const session = computed(() => props.detail.session);
</script>

<template>
  <div class="session-side">
    <SessionPanelFacts :detail="detail" />
    <UiDisclosure :title="t('session.sectionChangedFiles')" :icon="PhGitDiff" :count="session.changedFiles.length" open>
      <ChangedFileList :session="session" :project="detail.project" />
    </UiDisclosure>
    <UiDisclosure
      :title="t('session.linkedSessions')"
      :icon="PhLinkSimple"
      :count="selectedLinks.length"
      :open="selectedLinks.length > 0"
      data-testid="session-links"
    >
      <VirtualList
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
                @click="emit('removeLink', session.id, link.sessionId, link.title)"
              />
            </div>
            <RouterLink class="session-panel__link" :to="{ query: { ...route.query, session: link.sessionId } }">{{
              link.title
            }}</RouterLink>
          </div>
        </template>
      </VirtualList>
      <UiFlash v-if="linksError" tone="danger">{{ linksError }}</UiFlash>
      <div v-if="linksHaveMore" class="session-panel__item session-panel__item--action">
        <span v-if="linksCheckedNothing" data-testid="session-links-checked-nothing">{{
          t("common.checkedRowsHeldNothing")
        }}</span>
        <UiButton
          size="sm"
          variant="invisible"
          data-testid="session-links-more"
          :disabled="linksLoading"
          @click="sessionsStore.loadMoreLinks()"
          >{{ t("session.loadMoreLinks") }}</UiButton
        >
      </div>
      <div class="session-panel__item session-panel__item--action">
        <UiButton size="sm" :icon="PhPlus" @click="emit('addLink', session)">{{ t("session.addLink") }}</UiButton>
      </div>
    </UiDisclosure>
  </div>
</template>

<style scoped>
.session-side {
  display: grid;
  align-content: start;
  gap: var(--space-2);
}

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

.session-panel__item--action {
  justify-items: start;
}
</style>
