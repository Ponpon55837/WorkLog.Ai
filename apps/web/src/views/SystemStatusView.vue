<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { storeToRefs } from "pinia";
import { PhWarningCircle, PhArrowsClockwise, PhCheck, PhCircleDashed } from "@phosphor-icons/vue";
import ManagePage from "../components/layout/ManagePage.vue";
import AgentReadsBox from "../components/domain/AgentReadsBox.vue";
import StatusLabel from "../components/domain/StatusLabel.vue";
import UiBoxRow from "../components/ui/UiBoxRow.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiCopyButton from "../components/ui/UiCopyButton.vue";
import UiDisclosure from "../components/ui/UiDisclosure.vue";
import UiField from "../components/ui/UiField.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiIconButton from "../components/ui/UiIconButton.vue";
import UiSegmentedControl from "../components/ui/UiSegmentedControl.vue";
import UiSelect from "../components/ui/UiSelect.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import { navItems, type NavItem } from "../components/layout/navigation";
import { useDesktopLanguageStore } from "../stores/desktop-language";
import { usePreferencesStore } from "../stores/preferences";
import { useProjectsStore } from "../stores/projects";
import { useSystemStatusStore } from "../stores/system-status";
import { EDITOR_PROTOCOLS, editorProtocolLabels } from "../utils/code-links";
import { formatBytes, formatDayTime } from "../utils/format";
import {
  agentIssueCount as countAgentIssues,
  HEALTH_FOLDS,
  isFirstDay,
  systemProblems,
  type HealthFold,
} from "../utils/system-health";
import {
  agentConnectionGroups,
  agentSeenLeaseNoteKey,
  databaseInspectionStatus,
  databaseMaintenanceStatus,
  mcpReconnectStatusVisual,
  mcpRuntimeNote,
  mcpRuntimeStatusVisual,
  desktopLoginItemMismatch,
  reclaimVisual,
  desktopLoginItemStatusVisual,
  userServiceStatusVisual,
} from "../utils/status";
import { manageEntries, type SystemSection } from "../utils/manage";
import { LOCALE_OPTIONS, t, type MessageKey } from "../i18n";

/** The reader for /system-status: the status itself, or one of the sections chosen in the management list. */
const props = defineProps<{ section: SystemSection }>();

const RAIL_NAMES: Partial<Record<string, MessageKey>> = {
  dashboard: "nav.today",
  sessions: "nav.history",
  knowledge: "nav.knowledge",
  graph: "nav.workGraph",
  reports: "nav.reports",
};

const SETUP_COMMAND = "pnpm setup:agents";
const editorOptions = EDITOR_PROTOCOLS.map((value) => ({ value, label: editorProtocolLabels[value] }));
const FOLD_TITLES = {
  autostart: "systemStatus.startAutomaticallyAtLogin",
  files: "manage.fileLocations",
  maintenance: "manage.databaseMaintenance",
  connections: "manage.liveConnections",
} as const;

const router = useRouter();
const systemStatusStore = useSystemStatusStore();
const { editor, locale } = storeToRefs(usePreferencesStore());
const { changeLocale } = useDesktopLanguageStore();
const { projects, projectsLoaded, projectsFailed } = storeToRefs(useProjectsStore());
const {
  systemStatus: status,
  systemStatusLoading: loading,
  systemStatusError: error,
  databaseStatus,
} = storeToRefs(systemStatusStore);
const { agentSetupOpening, portSettingsOpening } = storeToRefs(systemStatusStore);
const { refreshSystemStatus, openDesktopAgentSetup, openDesktopPortSettings } = systemStatusStore;

/** Sections that had something wrong at least once: they open, and a later reading does not close them. */
const openedFolds = reactive(new Set<HealthFold>());

const title = computed(() => t(manageEntries.find((entry) => entry.key === props.section)!.title));
const firstDay = computed(() => projectsLoaded.value && isFirstDay(projects.value));
const problems = computed(() => (status.value ? systemProblems(status.value, firstDay.value) : []));
/** A failed reading is one more thing to deal with, even when an older one is still on screen. */
const problemCount = computed(() => problems.value.length + (error.value ? 1 : 0));
const conclusion = computed(() => {
  if (!status.value) return error.value ? t("manage.statusUnreadable") : t("manage.statusChecking");
  return problemCount.value === 0
    ? t("manage.statusAllNormal")
    : t("manage.statusProblems", { count: problemCount.value });
});
const lastWritten = computed(() =>
  projects.value.reduce((latest, project) => {
    const value = project.lastIngestedAt ?? "";
    return value > latest ? value : latest;
  }, ""),
);
const statusLead = computed(() => {
  const sentences: string[] = [];
  if (lastWritten.value) sentences.push(t("manage.lastWorkStored", { time: formatDayTime(lastWritten.value) }));
  else if (projectsLoaded.value && !projectsFailed.value) sentences.push(t("manage.noWorkStored"));
  const backup = status.value?.backups.latestAutomatic;
  if (backup) sentences.push(t("manage.lastBackupDone", { time: formatDayTime(backup.createdAt) }));
  else if (status.value?.backups.available && firstDay.value) sentences.push(t("manage.firstBackupTomorrow"));
  return sentences.join("");
});
const folds = computed(() =>
  HEALTH_FOLDS.map((key) => ({
    key,
    title: t(FOLD_TITLES[key]),
    problems: problems.value.filter((problem) => problem.fold === key).length,
    count: key === "connections" ? status.value?.mcp.activeProcesses : undefined,
  })).sort((a, b) => Number(b.problems > 0) - Number(a.problems > 0)),
);
const mcpStatus = computed(() => (status.value ? mcpRuntimeStatusVisual(status.value.mcp) : undefined));
/** Claude first, as the page lists them. */
const agentGroups = computed(() => (status.value ? [...agentConnectionGroups(status.value.agents)].reverse() : []));
const agentIssueCount = computed(() => (status.value ? countAgentIssues(status.value) : 0));
const agentLead = computed(() =>
  agentIssueCount.value === 0
    ? t("manage.agentsAllHealthy")
    : t("manage.agentsItemsToHandle", { count: agentIssueCount.value }),
);
const pageLead = computed(() => {
  if (!status.value) return undefined;
  if (props.section === "status") return statusLead.value;
  return props.section === "agents" ? agentLead.value : undefined;
});
const userServiceStatus = computed(() =>
  status.value ? userServiceStatusVisual(status.value.userService) : undefined,
);
const desktopLoginItem = computed(() => status.value?.desktop?.loginItem);
const desktopLoginItemStatus = computed(() => desktopLoginItemStatusVisual(desktopLoginItem.value));
const desktopLoginItemMismatched = computed(() =>
  desktopLoginItem.value ? desktopLoginItemMismatch(desktopLoginItem.value) : false,
);

const keyboardKeys = computed(() => [
  { keys: t("manage.keyStepKeys"), text: t("manage.keyStep") },
  { keys: "Enter", text: t("manage.keyRead") },
  { keys: "Esc", text: t("manage.keyBack") },
  { keys: "F", text: t("manage.keyFull") },
  { keys: "/", text: t("manage.keySearch") },
  {
    keys: t("manage.keyGo", { keys: navItems.map((item) => item.shortcut.slice(2).toUpperCase()).join(" ") }),
    text: navItems.map(pageName).join(t("common.listSeparator")),
  },
]);

const desktopAddress = computed(() => `http://127.0.0.1:${status.value?.desktop?.activePort ?? window.location.port}`);

/** The page's name as the navigation rail writes it, where the rail has a shorter one. */
function pageName(item: NavItem): string {
  const key = RAIL_NAMES[item.name];
  return key ? t(key) : item.label;
}

/** Hands the App the current page path only: the query and hash stay behind. */
function changePortInDesktopApp(): void {
  void openDesktopPortSettings(router.currentRoute.value.path);
}

watch(
  folds,
  (current) => {
    for (const fold of current) if (fold.problems > 0) openedFolds.add(fold.key);
  },
  { immediate: true },
);

systemStatusStore.setSystemStatusActive(true);

onBeforeUnmount(() => systemStatusStore.setSystemStatusActive(false));
</script>

<template>
  <ManagePage v-if="section === 'reads'" :title="title">
    <AgentReadsBox />
  </ManagePage>

  <ManagePage v-else :title="section === 'status' ? conclusion : title" :lead="pageLead" :pending="!status && !error">
    <template v-if="section === 'status' || section === 'agents'" #actions>
      <UiIconButton
        :icon="PhArrowsClockwise"
        :label="t('manage.checkAgain')"
        :disabled="loading"
        @click="refreshSystemStatus"
      />
    </template>

    <UiFlash v-if="error" class="manage-section" tone="danger" :title="t('systemStatus.couldNotLoadSystemStatus')">
      {{ error }}
      <template #actions
        ><UiButton size="sm" @click="refreshSystemStatus">{{ t("common.retry") }}</UiButton></template
      >
    </UiFlash>

    <UiSkeleton v-if="loading && !status" variant="card" :count="4" :label="t('systemStatus.loadingSystemStatus')" />

    <template v-else-if="status && section === 'status'">
      <section v-if="problems.length > 0" class="manage-section">
        <h2>{{ t("manage.toHandle") }}</h2>
        <ul class="system-status__problems" data-testid="status-problems">
          <li
            v-for="problem in problems"
            :key="problem.key"
            :data-testid="problem.key === 'storage' ? 'storage-risk' : `status-problem-${problem.key}`"
          >
            <PhWarningCircle :size="18" class="system-status__problem-icon" aria-hidden="true" />
            <div>
              <p
                :data-testid="
                  status.desktop?.storageRisk?.risk === 'unknown' && problem.key === 'storage'
                    ? 'storage-risk-unknown'
                    : undefined
                "
              >
                {{ problem.text }}
              </p>
              <p v-if="problem.detail" class="manage-note">{{ problem.detail }}</p>
              <RouterLink
                v-if="problem.link === 'agents'"
                :to="{ name: 'system-status', query: { section: 'agents' } }"
                >{{ t("manage.goToAgents") }}</RouterLink
              >
              <RouterLink v-else-if="problem.link === 'backup'" :to="{ name: 'projects', params: { tab: 'backup' } }">{{
                t("manage.goToBackups")
              }}</RouterLink>
            </div>
          </li>
        </ul>
      </section>

      <section class="manage-section">
        <h2>{{ t("manage.currentState") }}</h2>
        <dl class="manage-kv" data-testid="status-now">
          <dt>{{ t("systemStatus.appVersion") }}</dt>
          <dd>
            <span :title="t('manage.supportsFormat', { version: status.schemaVersion })">v{{ status.version }}</span>
            <span v-if="status.mcp.updateAvailable" class="manage-note" data-testid="version-update">{{
              t("manage.updateAvailableNote")
            }}</span>
          </dd>
          <dt>{{ t("systemStatus.database") }}</dt>
          <dd>
            {{
              status.database.bytes === null ? t("systemStatus.unavailableValue") : formatBytes(status.database.bytes)
            }}
            · {{ t("manage.dataFormat", { version: status.database.schemaVersion ?? t("systemStatus.unknown") }) }}
            <StatusLabel v-if="databaseStatus.tone !== 'success'" :status="databaseStatus" />
          </dd>
          <dt>{{ t("systemStatus.backupsLabel") }}</dt>
          <dd>
            <RouterLink v-if="status.backups.available" :to="{ name: 'projects', params: { tab: 'backup' } }">{{
              t("manage.backupCount", { count: status.backups.count, size: formatBytes(status.backups.totalBytes) })
            }}</RouterLink>
            <template v-else>{{ t("systemStatus.thisDatabaseDoesNotSupport") }}</template>
          </dd>
          <dt>{{ t("manage.liveUpdates") }}</dt>
          <dd>{{ t("manage.liveUpdateCount", { count: status.sseConnections }) }}</dd>
          <dt>{{ t("manage.recordingScope") }}</dt>
          <dd>{{ t("manage.recordingScopeText") }}</dd>
        </dl>
      </section>

      <div class="manage-section">
        <UiDisclosure
          v-for="fold in folds"
          :key="fold.key"
          flat
          :title="fold.title"
          :count="fold.count"
          :hint="fold.problems > 0 ? t('manage.foldProblems', { count: fold.problems }) : undefined"
          :open="openedFolds.has(fold.key)"
          :data-testid="`status-fold-${fold.key}`"
        >
          <template v-if="fold.key === 'autostart'">
            <div v-if="status.desktop?.managed" data-testid="user-service">
              <StatusLabel :status="desktopLoginItemStatus" />
              <template v-if="desktopLoginItem?.supported">
                <UiBoxRow :title="t('systemStatus.appLoginItemChoice')" data-testid="app-login-item-choice">
                  <template #meta>{{
                    desktopLoginItem.desired ? t("systemStatus.appLoginItemOn") : t("systemStatus.appLoginItemOff")
                  }}</template>
                </UiBoxRow>
                <UiBoxRow :title="t('systemStatus.appLoginItemSystem')" data-testid="app-login-item-system">
                  <template #meta>{{
                    desktopLoginItem.system === "unknown"
                      ? t("systemStatus.appLoginItemUnknown")
                      : desktopLoginItem.system === "enabled"
                        ? t("systemStatus.appLoginItemOn")
                        : t("systemStatus.appLoginItemOff")
                  }}</template>
                </UiBoxRow>
              </template>
              <p
                v-if="desktopLoginItemMismatched"
                class="system-status__row-note system-status__box-note"
                data-testid="app-login-item-mismatch"
              >
                {{ t("systemStatus.appLoginItemMismatch") }}
              </p>
              <p v-if="desktopLoginItem?.supported" class="system-status__row-note system-status__box-note">
                {{ t("systemStatus.appLoginItemChangeInApp") }}
              </p>
              <UiBoxRow :title="t('systemStatus.appDatabase')">
                <template #meta
                  ><code class="system-status__location" data-testid="app-database-path">{{
                    status.database.path
                  }}</code></template
                >
              </UiBoxRow>
              <UiBoxRow v-if="status.desktop.backupDirectory" :title="t('systemStatus.appBackupFolder')">
                <template #meta
                  ><code class="system-status__location" data-testid="app-backup-directory">{{
                    status.desktop.backupDirectory
                  }}</code></template
                >
              </UiBoxRow>
              <!-- The old Task Scheduler / LaunchAgent / systemd service is shown only when it is still there. -->
              <div
                v-if="status.desktop?.legacyService"
                class="system-status__setup"
                data-testid="legacy-service-warning"
              >
                <UiFlash tone="attention">
                  {{ t("systemStatus.legacyServiceWarning") }}
                </UiFlash>
                <p
                  v-if="status.desktop.legacyService.running === 'stopped'"
                  data-testid="legacy-service-starts-at-login"
                >
                  {{ t("systemStatus.legacyServiceStartsAtLogin") }}
                </p>
                <p data-testid="legacy-service-turn-off">{{ t("systemStatus.legacyServiceTurnOffInApp") }}</p>
              </div>
            </div>
            <div v-else data-testid="user-service">
              <StatusLabel v-if="userServiceStatus" :status="userServiceStatus" />
              <UiBoxRow
                :title="t('systemStatus.serviceManager')"
                :meta="status.userService.manager ?? t('systemStatus.notSupportedOnThisPlatform')"
              />
              <UiBoxRow
                :title="t('systemStatus.startAtLogin')"
                :meta="
                  status.userService.enabled === null
                    ? t('systemStatus.cannotTell')
                    : status.userService.enabled
                      ? t('common.yes')
                      : t('common.no')
                "
              />
              <UiBoxRow :title="t('systemStatus.serviceConfiguration')">
                <template #meta>
                  <code class="system-status__location">{{
                    status.userService.configPath ?? t("systemStatus.notApplicable")
                  }}</code>
                </template>
              </UiBoxRow>
              <UiBoxRow :title="t('systemStatus.serviceLog')">
                <template #meta
                  ><code class="system-status__location">{{ status.userService.logPath }}</code></template
                >
              </UiBoxRow>
              <UiBoxRow :title="t('systemStatus.databaseUsedByTheService')">
                <template #meta
                  ><code class="system-status__location">{{ status.userService.databasePath }}</code></template
                >
              </UiBoxRow>
              <UiBoxRow :title="t('systemStatus.serviceBackupFolder')">
                <template #meta
                  ><code class="system-status__location">{{ status.userService.backupDirectory }}</code></template
                >
              </UiBoxRow>
            </div>
          </template>
          <template v-else-if="fold.key === 'files'">
            <UiBoxRow :title="t('systemStatus.location')">
              <template #meta
                ><code class="system-status__location">{{ status.database.path }}</code></template
              >
            </UiBoxRow>
            <UiBoxRow :title="t('systemStatus.serviceBackupFolder')">
              <template #meta
                ><code class="system-status__location">{{
                  status.desktop?.backupDirectory ?? status.userService.backupDirectory
                }}</code></template
              >
            </UiBoxRow>
            <UiBoxRow :title="t('systemStatus.latestAutomaticBackup')">
              <template #meta>
                <template v-if="status.backups.latestAutomatic">
                  <time :datetime="status.backups.latestAutomatic.createdAt">
                    {{ formatDayTime(status.backups.latestAutomatic.createdAt) }}
                  </time>
                  <code class="system-status__location">{{ status.backups.latestAutomatic.fileName }}</code>
                </template>
                <span v-else>{{ t("systemStatus.noAutomaticBackupsYet") }}</span>
              </template>
            </UiBoxRow>
          </template>
          <template v-else-if="fold.key === 'maintenance'">
            <UiBoxRow v-if="status.maintenance" :title="t('systemStatus.maintenanceResult')">
              <template #labels>
                <StatusLabel :status="databaseMaintenanceStatus[status.maintenance.status]" />
                <StatusLabel
                  v-if="status.maintenance.failureCode"
                  :status="databaseInspectionStatus.unhealthy"
                  :text="status.maintenance.failureCode"
                />
              </template>
              <template #meta>
                {{ formatDayTime(status.maintenance.completedAt ?? status.maintenance.startedAt) }}
              </template>
              <p class="system-status__maintenance-meta">
                {{
                  t("systemStatus.backupSessionsKnowledge", {
                    backupFileName: status.maintenance.backupFileName,
                    indexedSessions: status.maintenance.indexedSessions,
                    indexedKnowledge: status.maintenance.indexedKnowledge,
                  })
                }}
              </p>
            </UiBoxRow>
            <UiBoxRow
              v-if="status.database.reclaimableBytes !== undefined"
              :title="t('systemStatus.reclaimableSpace')"
              data-testid="reclaimable-space"
            >
              <template #labels>
                <StatusLabel :status="reclaimVisual(status.database.reclaimSuggested)" />
              </template>
              <template #meta>{{ formatBytes(status.database.reclaimableBytes) }}</template>
              <p v-if="status.desktop?.managed" class="system-status__maintenance-meta">
                {{ t("systemStatus.reclaimInApp") }}
              </p>
            </UiBoxRow>
            <UiBoxRow
              v-if="!status.maintenance"
              :title="t('systemStatus.noMaintenanceHistory')"
              :meta="
                t(
                  status.desktop?.managed
                    ? 'systemStatus.recentResultsAppearAfterMaintenance'
                    : 'systemStatus.recentResultsAppearAfterRunning',
                )
              "
            />
          </template>
          <template v-else>
            <div data-testid="mcp-connection">
              <StatusLabel v-if="mcpStatus" :status="mcpStatus" />
              <UiBoxRow :title="t('systemStatus.reconnect')" data-testid="agent-mcp-reconnect">
                <template #labels><StatusLabel :status="mcpReconnectStatusVisual(status.mcp)" /></template>
                <template #meta>{{ mcpRuntimeNote(status.mcp) }}</template>
              </UiBoxRow>
              <p
                v-if="status.mcp.activeProcesses === 0 && status.mcp.agentObservedWithoutLease"
                class="system-status__row-note system-status__box-note"
                data-testid="mcp-agent-seen-without-lease"
              >
                {{ t(agentSeenLeaseNoteKey(status.mcp)) }}
              </p>
              <UiBoxRow
                :title="t('systemStatus.processesWithAnUpdateAvailable')"
                :meta="
                  t('systemStatus.updateAvailableProcessCount', {
                    updateAvailableProcesses: status.mcp.updateAvailableProcesses,
                  })
                "
              />
              <UiBoxRow
                :title="t('systemStatus.processesThatNeedToReconnect')"
                :meta="t('systemStatus.outdatedProcessCount', { outdatedProcesses: status.mcp.outdatedProcesses })"
              />
              <p>
                <RouterLink :to="{ name: 'system-status', query: { section: 'agents' } }">{{
                  t("manage.goToAgents")
                }}</RouterLink>
              </p>
            </div>
          </template>
        </UiDisclosure>
      </div>
      <p v-if="status.desktop?.managed" class="manage-section manage-note">{{ t("manage.fullDiagnostics") }}</p>
    </template>

    <template v-else-if="status && section === 'agents'">
      <div data-testid="agent-connections" class="system-status__agents">
        <div v-if="status.desktop?.managed" class="system-status__setup" data-testid="desktop-agent-setup">
          <div>
            <UiButton :disabled="agentSetupOpening" @click="openDesktopAgentSetup">{{
              t("systemStatus.openAgentSetupInDesktopApp")
            }}</UiButton>
          </div>
        </div>
        <!-- The desktop App never shows a command: its own Agent setup (the button above) does the same work. -->
        <div
          v-if="agentIssueCount > 0 && status.desktop?.managed"
          class="system-status__setup"
          data-testid="agent-setup-hint-desktop"
        >
          <p>{{ t("systemStatus.agentsInOtherProjectsNeedDesktop") }}</p>
        </div>
        <div v-else-if="agentIssueCount > 0" class="system-status__setup" data-testid="agent-setup-hint">
          <p>
            {{ t("systemStatus.agentsInOtherProjectsNeed") }}
          </p>
          <div class="system-status__command">
            <code>{{ SETUP_COMMAND }}</code>
            <UiCopyButton :text="SETUP_COMMAND" size="sm" :label="t('systemStatus.copyCommand')" />
          </div>
        </div>
        <section v-for="group in agentGroups" :key="group.agent" class="manage-section">
          <h2>{{ group.agent }}</h2>
          <ul class="system-status__parts">
            <li v-for="row in group.rows" :key="row.kind" :data-testid="`agent-${row.kind}`">
              <component :is="row.status.tone === 'success' ? PhCheck : PhCircleDashed" :size="16" aria-hidden="true" />
              <div>
                <p>{{ row.text }}</p>
                <p v-if="row.note" class="manage-note">{{ row.note }}</p>
                <p v-if="row.status.label !== row.text && row.status.tone === 'success'" class="manage-note">
                  {{ row.status.label }}
                </p>
                <code class="system-status__location">{{ row.location }}</code>
              </div>
            </li>
          </ul>
        </section>
      </div>
    </template>

    <template v-else-if="status">
      <section id="preferences" class="manage-section system-status__preference" data-testid="preferences">
        <UiField group :label="t('common.language')" :hint="t('systemStatus.changesInterfaceTextOnlySessions')">
          <UiSegmentedControl
            :model-value="locale"
            :options="LOCALE_OPTIONS"
            :label="t('common.language')"
            @update:model-value="changeLocale"
          />
        </UiField>
        <UiField :label="t('systemStatus.openFilesInAnEditor')" :hint="t('systemStatus.onceChosenOpenInEditor')">
          <UiSelect v-model="editor" :options="editorOptions" :label="t('systemStatus.openFilesInAnEditor')" />
        </UiField>
      </section>

      <section v-if="status.desktop?.managed" class="manage-section" data-testid="desktop-port">
        <h2>{{ t("systemStatus.desktopApp") }}</h2>
        <UiBoxRow :title="t('systemStatus.effectiveAddress')">
          <template #meta
            ><code class="system-status__location" data-testid="desktop-address">{{ desktopAddress }}</code></template
          >
        </UiBoxRow>
        <div class="system-status__setup">
          <p>{{ t("systemStatus.portChangeHint") }}</p>
          <div>
            <UiButton :disabled="portSettingsOpening" @click="changePortInDesktopApp">{{
              t("systemStatus.changePortInDesktopApp")
            }}</UiButton>
          </div>
        </div>
      </section>

      <section class="manage-section system-status__keys" data-testid="keyboard-keys">
        <h2>{{ t("manage.keyboard") }}</h2>
        <dl class="manage-kv">
          <template v-for="entry in keyboardKeys" :key="entry.keys">
            <dt>
              <kbd>{{ entry.keys }}</kbd>
            </dt>
            <dd>{{ entry.text }}</dd>
          </template>
        </dl>
      </section>
    </template>
  </ManagePage>
</template>

<style scoped>
.system-status__problems {
  margin: 0;
  padding: 0;
  list-style: none;
}

.system-status__problems li {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}

.system-status__problem-icon {
  flex: none;
  margin-top: 2px;
  color: var(--attention);
}

.system-status__setup {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.system-status__command {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-canvas);
}

.system-status__command code {
  flex: 1;
  min-width: 0;
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}

.system-status__row-note {
  margin: var(--space-1) 0 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* A note placed between rows rather than inside one. */
.system-status__box-note {
  margin: 0;
  padding: var(--space-2) 0 var(--space-3);
  border-top: 1px solid var(--border-muted);
  overflow-wrap: anywhere;
}

.system-status__parts {
  margin: 0;
  padding: 0;
  list-style: none;
}

.system-status__parts li {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}

.system-status__parts li > svg {
  flex: none;
  margin-top: 2px;
  color: var(--fg-muted);
}

.system-status__parts li > div {
  min-width: 0;
}

.system-status__location {
  display: block;
  overflow-wrap: anywhere;
  white-space: normal;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}

.system-status__preference {
  display: grid;
  gap: var(--space-4);
}

/* Plain text here, as approved; the "G then …" entry names every page letter and wraps in its column. */
.system-status__keys kbd {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  white-space: normal;
}

.system-status__preference :deep(.ui-segmented) {
  align-self: flex-start;
  justify-self: start;
}

.system-status__maintenance-meta {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
