<script setup lang="ts">
import { ref } from "vue";
import type { SessionDetail, VerificationUpdateRecord } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { sessionVerificationVisual, unreadableStatus } from "../../utils/status";
import UiDisclosure from "../ui/UiDisclosure.vue";
import VirtualList from "../VirtualList.vue";
import EventCorrection from "./EventCorrection.vue";
import VerificationGapChanges from "./VerificationGapChanges.vue";
import { t } from "../../i18n";

/** What happened while a Session ran and since: its events, hand-off text and changes made to it. */
defineProps<{ detail: SessionDetail }>();

/** The events and Verification updates whose change is on show. */
const openChanges = ref(new Set<string>());

function verificationLabel(entry: VerificationUpdateRecord, side: "previous" | "resulting"): string {
  return entry.unreadable?.includes(side)
    ? unreadableStatus.label
    : sessionVerificationVisual({ verification: entry[side] }).label;
}

function voidHistoryLabel(entry: { targetType: string; action: string }): string {
  const target = entry.targetType === "session" ? "Session" : "Evidence";
  return entry.action === "voided" ? t("session.voided", { target }) : t("session.restored", { target });
}
</script>

<template>
  <UiDisclosure flat heading :title="t('session.sectionEvents')" :count="detail.events.length">
    <VirtualList
      :items="detail.events"
      :item-key="(event) => event.id"
      :enabled="detail.events.length > 5"
      :estimate-item-height="72"
      max-height="min(38vh, 360px)"
      :label="t('session.sessionEventsList')"
    >
      <template #default="{ item: event }">
        <div class="session-panel__event">
          <code>{{ event.type }}</code>
          <div>
            <span>{{ event.summary }}</span>
            <EventCorrection
              :event="event"
              :open="openChanges.has(event.id)"
              @update:open="(open) => (open ? openChanges.add(event.id) : openChanges.delete(event.id))"
            />
            <time :title="formatDate(event.occurredAt)">{{ formatRelative(event.occurredAt) }}</time>
          </div>
        </div>
      </template>
    </VirtualList>
    <UiDisclosure flat heading v-if="detail.rawSnapshots.length" :title="t('session.sectionHandoffSnapshot')">
      <pre class="session-panel__snapshot">{{ detail.rawSnapshots[0]?.content }}</pre>
    </UiDisclosure>
    <UiDisclosure
      flat
      heading
      v-if="detail.verificationHistory.length"
      :title="t('session.verificationChangeHistory')"
      :count="detail.verificationHistory.length"
    >
      <VirtualList
        :items="detail.verificationHistory"
        :item-key="(entry) => entry.id"
        :enabled="detail.verificationHistory.length > 4"
        :estimate-item-height="72"
        max-height="min(32vh, 320px)"
        :label="t('session.verificationChangeHistoryList')"
      >
        <template #default="{ item: entry }">
          <div class="session-panel__event">
            <code>{{ entry.source === "web" ? "Web UI" : "Agent" }}</code>
            <div>
              <span
                >{{ verificationLabel(entry, "previous") }} → {{ verificationLabel(entry, "resulting")
                }}<template v-if="entry.resulting?.summary">{{
                  t("session.summarySuffix", { summary: entry.resulting.summary })
                }}</template></span
              >
              <VerificationGapChanges
                :entry="entry"
                :open="openChanges.has(entry.id)"
                @update:open="(open) => (open ? openChanges.add(entry.id) : openChanges.delete(entry.id))"
              />
              <time :title="formatDate(entry.createdAt)">{{ formatRelative(entry.createdAt) }}</time>
            </div>
          </div>
        </template>
      </VirtualList>
    </UiDisclosure>
    <UiDisclosure
      flat
      heading
      v-if="detail.voidHistory.length"
      :title="t('session.voidHistory')"
      :count="detail.voidHistory.length"
    >
      <VirtualList
        :items="detail.voidHistory"
        :enabled="detail.voidHistory.length > 4"
        :estimate-item-height="72"
        max-height="min(32vh, 320px)"
        :label="t('session.sessionVoidHistoryList')"
      >
        <template #default="{ item: entry }">
          <div class="session-panel__event">
            <code>{{ voidHistoryLabel(entry) }}</code>
            <div>
              <span>{{ entry.reason ?? t("session.noReasonGiven") }}</span>
              <time :title="formatDate(entry.occurredAt)">{{ formatRelative(entry.occurredAt) }}</time>
            </div>
          </div>
        </template>
      </VirtualList>
    </UiDisclosure>
  </UiDisclosure>
</template>

<style scoped>
.session-panel__event {
  display: flex;
  gap: var(--space-3);
  padding: 6px var(--space-3);
  border-top: 1px solid var(--border-muted);
  font-size: var(--text-sm);
}

.session-panel__event:first-child {
  border-top: 0;
}

.session-panel__event code {
  flex: 0 0 90px;
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.session-panel__event > div {
  display: grid;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.session-panel__event time {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.session-panel__snapshot {
  max-height: 320px;
  margin: 0;
  padding: var(--space-3);
  overflow: auto;
  color: var(--fg-muted);
  line-height: 1.6;
  white-space: pre-wrap;
}
</style>
