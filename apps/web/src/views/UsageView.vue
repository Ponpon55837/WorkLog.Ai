<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhCopy, PhWarning } from "@phosphor-icons/vue";
import ManagePage from "../components/layout/ManagePage.vue";
import type { UsageRange } from "@work-intelligence/core";
import UsageBlockCard from "../components/domain/UsageBlockCard.vue";
import UsageBreakdowns from "../components/domain/UsageBreakdowns.vue";
import UsageComposition from "../components/domain/UsageComposition.vue";
import UsageControls from "../components/domain/UsageControls.vue";
import UsageShared from "../components/domain/UsageShared.vue";
import UsageSummary from "../components/domain/UsageSummary.vue";
import UsageTrend from "../components/domain/UsageTrend.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiDialog from "../components/ui/UiDialog.vue";
import UiDisclosure from "../components/ui/UiDisclosure.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiSegmentedControl from "../components/ui/UiSegmentedControl.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiTextarea from "../components/ui/UiTextarea.vue";
import UiTextInput from "../components/ui/UiTextInput.vue";
import UiField from "../components/ui/UiField.vue";
import { useUsageStore } from "../stores/usage";
import { formatCount, formatMilliseconds, formatTokens } from "../utils/format";
import { buildUsageScanRequest, canScanUsage, usageProblemMessage, type UsageScanControls } from "../utils/usage";
import { t } from "../i18n";

const usageStore = useUsageStore();
const {
  projects,
  projectById,
  projectsLoaded,
  projectsError,
  scanResult: result,
  scanning,
  scanError,
} = storeToRefs(usageStore);

const controls = ref<UsageScanControls>({
  all: false,
  projectIds: [],
  range: "7d",
  since: "",
  until: "",
  manualFolders: [],
});
/** The choices the numbers on screen were scanned with. */
const scannedControls = ref<string | null>(null);
const previewOpen = ref(false);
let initialized = false;

const rangeOptions: { value: UsageRange; label: string }[] = [
  { value: "7d", label: t("usage.range7d") },
  { value: "30d", label: t("usage.range30d") },
  { value: "custom", label: t("usage.rangeCustom") },
];

/** The first scan decides how many lines the title and the reason take. */
const firstScanPending = computed(
  () => !result.value && !scanError.value && !projectsError.value && (!projectsLoaded.value || scanning.value),
);
const canScan = computed(() => canScanUsage(controls.value) && !scanning.value);
const isEmpty = computed(() => {
  const value = result.value;
  if (!value) return false;
  const { input, output, cacheRead, cacheCreation } = value.tokens;
  return value.totals.turns === 0 && value.totals.toolCalls === 0 && input + output + cacheRead + cacheCreation === 0;
});
const scanned = computed<UsageScanControls>(() =>
  scannedControls.value ? (JSON.parse(scannedControls.value) as UsageScanControls) : controls.value,
);
const rangeName = computed(() => {
  if (scanned.value.range === "7d") return t("manage.usageLast7Days");
  return scanned.value.range === "30d" ? t("manage.usageLast30Days") : t("manage.usageThisPeriod");
});
const conclusion = computed(() => {
  if (!result.value) {
    if (scanning.value) return t("manage.usageScanning");
    return scanError.value ? t("usage.errorTitle") : t("manage.usageNotScanned");
  }
  return isEmpty.value
    ? t("manage.usageNothing", { range: rangeName.value })
    : t("manage.usageUsed", { range: rangeName.value, total: formatTokens(result.value.tokens.primary) });
});
/** Anything left unread can only make the numbers lower than what was used. */
const readIncomplete = computed(
  () =>
    !!result.value && result.value.problems.length + result.value.unreadableFiles + result.value.unattributedFiles > 0,
);
/** One sentence under the title: what is counted, or why there is nothing to show. */
const reason = computed(() => {
  if (scanError.value) return scanError.value;
  return isEmpty.value ? t("usage.emptyDescription") : t("manage.usageLead");
});
const exactTotal = computed(() => (result.value ? formatCount(result.value.tokens.primary) : undefined));
const selectionChanged = computed(
  () => !!scannedControls.value && scannedControls.value !== JSON.stringify(controls.value),
);
const selectedCount = computed(() => (controls.value.all ? projects.value.length : controls.value.projectIds.length));
const cacheNote = computed(() => {
  const value = result.value;
  if (!value) return "";
  const { reused, appended, parsed, parentProbes } = value.cache;
  return t(parentProbes > 0 ? "usage.cacheNoteWithParents" : "usage.cacheNote", {
    reused,
    appended,
    parsed,
    parentProbes,
    duration: formatMilliseconds(value.durationMs),
  });
});
const problemMessages = computed(() =>
  (result.value?.problems ?? []).map((item) =>
    t("usage.problemItem", {
      project: projectById.value.get(item.projectId)?.name ?? item.projectId,
      message: usageProblemMessage(item.problem),
    }),
  ),
);

function scan(): void {
  if (!canScan.value) return;
  scannedControls.value = JSON.stringify(controls.value);
  void usageStore.runScan(buildUsageScanRequest(controls.value));
}

function update(patch: Partial<UsageScanControls>): void {
  controls.value = { ...controls.value, ...patch };
}

async function copyPreview(): Promise<void> {
  if (await usageStore.copyForAgent()) previewOpen.value = false;
}

watch(
  projectsLoaded,
  (loaded) => {
    if (!loaded || initialized) return;
    initialized = true;
    const current = projects.value.find((project) => project.current);
    controls.value = current
      ? { ...controls.value, projectIds: [current.id] }
      : { ...controls.value, all: projects.value.length > 0 };
    scan();
  },
  { immediate: true },
);

usageStore.setUsageActive(true);
onBeforeUnmount(() => usageStore.setUsageActive(false));
</script>

<template>
  <ManagePage class="usage" :title="conclusion" :title-hint="exactTotal" :lead="reason" :pending="firstScanPending">
    <template #actions>
      <UiSegmentedControl
        :model-value="controls.range"
        :options="rangeOptions"
        :label="t('usage.range')"
        @update:model-value="update({ range: $event })"
      />
      <UiButton :disabled="!result" data-testid="usage-copy-for-agent" @click="previewOpen = true">{{
        t("usage.copyForAgent")
      }}</UiButton>
    </template>

    <div v-if="controls.range === 'custom'" class="manage-section usage__dates">
      <UiField :label="t('usage.since')">
        <UiTextInput
          :model-value="controls.since"
          type="date"
          :label="t('usage.since')"
          @update:model-value="update({ since: $event })"
        />
      </UiField>
      <UiField :label="t('usage.until')">
        <UiTextInput
          :model-value="controls.until"
          type="date"
          :label="t('usage.until')"
          @update:model-value="update({ until: $event })"
        />
      </UiField>
    </div>

    <UiDisclosure
      class="manage-section"
      flat
      :data-held="firstScanPending"
      :title="t('manage.usageProjects')"
      :count="selectedCount"
      data-testid="usage-picker"
    >
      <UsageControls v-model="controls">
        <template #actions>
          <UiButton variant="primary" :loading="scanning" :disabled="!canScan" data-testid="usage-scan" @click="scan">{{
            t("usage.scan")
          }}</UiButton>
        </template>
      </UsageControls>
    </UiDisclosure>
    <p v-if="selectionChanged" class="manage-note usage__changed" data-testid="usage-selection-changed">
      {{ t("manage.usageSelectionChanged") }}
      <UiButton size="sm" :loading="scanning" :disabled="!canScan" @click="scan">{{ t("usage.scan") }}</UiButton>
    </p>

    <div class="manage-section usage__results">
      <div v-if="scanError" data-testid="usage-error">
        <UiButton :disabled="!canScan" @click="scan">{{ t("common.retry") }}</UiButton>
      </div>

      <template v-if="scanning && !result">
        <UiSkeleton variant="card" :count="2" :label="t('usage.scanning')" />
        <UiSkeleton variant="card" :count="2" quiet />
      </template>

      <template v-else-if="result">
        <p v-if="readIncomplete" class="usage__low">
          <PhWarning :size="18" aria-hidden="true" />{{ t("manage.usageMayBeLow") }}
        </p>

        <UiFlash
          v-if="problemMessages.length > 0"
          tone="attention"
          :title="t('usage.problemsTitle')"
          data-testid="usage-problems"
        >
          <ul class="usage__problems">
            <li v-for="message in problemMessages" :key="message">{{ message }}</li>
          </ul>
        </UiFlash>

        <UiFlash
          v-if="result.unreadableFiles > 0"
          tone="attention"
          :title="t('usage.unreadableTitle')"
          data-testid="usage-unreadable"
        >
          {{ t("usage.unreadableDescription", { count: result.unreadableFiles }) }}
        </UiFlash>

        <UiFlash
          v-if="result.unattributedFiles > 0"
          tone="attention"
          :title="t('usage.unattributedTitle')"
          data-testid="usage-unattributed"
        >
          {{ t("usage.unattributedDescription", { count: result.unattributedFiles }) }}
        </UiFlash>

        <UiFlash
          v-if="result.forkParents.unverifiedForks > 0"
          tone="attention"
          :title="t('usage.forkUnverifiedTitle')"
          data-testid="usage-fork-unverified"
        >
          {{ t("usage.forkUnverifiedDescription", { count: result.forkParents.unverifiedForks }) }}
        </UiFlash>

        <template v-if="!isEmpty">
          <UsageTrend class="manage-section" />
          <UsageSummary class="manage-section" />
          <UsageBlockCard class="manage-section" />
          <div class="manage-section">
            <UsageBreakdowns />
            <UsageComposition />
            <UsageShared />
          </div>
          <p class="manage-section manage-note">{{ cacheNote }}</p>
        </template>
      </template>
    </div>
  </ManagePage>

  <UiDialog
    :open="previewOpen"
    :title="t('usage.copyForAgent')"
    :description="t('usage.previewDescription')"
    size="lg"
    :saving="false"
    @close="previewOpen = false"
  >
    <UiTextarea
      :model-value="result?.forAgentText ?? ''"
      :rows="14"
      mono
      readonly
      :aria-label="t('usage.previewLabel')"
    />
    <template #footer>
      <UiButton @click="previewOpen = false">{{ t("common.close") }}</UiButton>
      <UiButton variant="primary" :icon="PhCopy" data-testid="usage-copy-confirm" @click="copyPreview">{{
        t("usage.copyForAgent")
      }}</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.usage__dates {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
}

/* The cards inside size against the column, not the window. */
.usage__results {
  container: usage-results / inline-size;
}

.usage__changed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.usage__low {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.usage__low svg {
  flex: none;
  margin-top: 3px;
  color: var(--attention);
}

/* Warnings are plain lines in the column, as approved. */
.usage__results :deep(.ui-flash--attention) {
  border: 0;
  background: none;
  padding-inline: 0;
}

.usage__problems {
  margin: 0;
  padding-left: var(--space-4);
}
</style>
