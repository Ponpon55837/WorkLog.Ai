<script setup lang="ts">
import { computed, useId } from "vue";
import type { ImportDifferenceRow, ImportSide } from "@work-intelligence/core";
import { formatDate } from "../../utils/format";
import type { DifferenceWait } from "../../utils/import-differences";
import { differenceShown } from "../../utils/import-difference-names";
import { markedName } from "../../utils/record-mark";
import { importDifferenceFieldLabels, projectDataTableLabels } from "../../utils/labels";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import ImportDifferenceField from "./ImportDifferenceField.vue";
import ImportLinkCopies from "./ImportLinkCopies.vue";
import { t } from "../../i18n";

/** One record that differs on each side: what differs, and which copy the import takes. */
const props = defineProps<{
  row: ImportDifferenceRow;
  projectName: string;
  side: ImportSide | "undecided";
  /** What is to be answered too before `side` is taken. */
  waitsFor?: DifferenceWait | undefined;
  /** Chosen by the user on this row, not by time or for all. */
  picked: boolean;
  disabled: boolean;
}>();
const emit = defineEmits<{ choose: [side: ImportSide] }>();
const open = defineModel<boolean>("open", { required: true });

const panelId = useId();

const sides = computed((): Array<{ value: ImportSide | "undecided"; label: string }> => [
  { value: "local", label: t("importDifferences.local") },
  { value: "file", label: t("importDifferences.file") },
]);
const facts = computed(() => [
  props.projectName,
  props.row.origin === "both_changed"
    ? t("importDifferences.origin.bothChanged")
    : t("importDifferences.origin.orderUnknown"),
]);
const shown = computed(() => differenceShown(props.row));
const name = computed(() => shown.value.names.join(t("common.listSeparator")));
const changed = computed((): Record<ImportSide, string> => ({
  local: changedAt(props.row.localChangedAt, "local"),
  file: changedAt(props.row.fileChangedAt, "file"),
}));
const times = computed(() =>
  (["local", "file"] as const).map((side) =>
    t("importDifferences.changedAt", { side: t(`importDifferences.${side}`), time: changed.value[side] }),
  ),
);
const linkTimes = computed((): Record<ImportSide, string> => ({
  local: t("importDifferences.link.changed", { time: changed.value.local }),
  file: t("importDifferences.link.changed", { time: changed.value.file }),
}));
const cardNames = computed((): Record<ImportSide, string> => {
  const { local, file } = shown.value.said ?? { local: "", file: "" };
  return {
    local: t("importDifferences.link.ofSide", { side: t("importDifferences.local"), said: local }),
    file: t("importDifferences.link.ofSide", { side: t("importDifferences.file"), said: file }),
  };
});
const standing = computed(() => {
  if (props.waitsFor?.table === "sessions") {
    return t("importDifferences.why.session", { name: markedName(props.waitsFor.name, props.waitsFor.mark) });
  }
  if (props.waitsFor) return t("importDifferences.why.decisions");
  if (props.side === "undecided") return t("importDifferences.why.undecided");
  return props.picked ? t("importDifferences.why.picked") : "";
});
const fieldNames = computed(() =>
  props.row.fields.map(({ field }) => importDifferenceFieldLabels[field]).join(t("common.listSeparator")),
);
const toggleLabel = computed(() =>
  open.value ? t("importDifferences.hideDifference") : t("importDifferences.showDifference"),
);

function changedAt(at: string | null, side: ImportSide): string {
  const time = at ? formatDate(at) : t("importDifferences.timeUnknown");
  return props.row.newer === side ? `${time}${t("importDifferences.newerMark")}` : time;
}
</script>

<template>
  <article class="import-difference" data-testid="import-difference">
    <div class="import-difference__text">
      <div class="import-difference__title">
        <UiLabel>{{ projectDataTableLabels[row.table] }}</UiLabel>
        <span v-if="row.link" class="import-difference__meta">{{ facts.join(" · ") }}</span>
        <span v-else class="import-difference__name">
          <span v-for="line in shown.names" :key="line">{{ line }}</span>
        </span>
      </div>
      <template v-if="!row.link">
        <span class="import-difference__meta">{{ facts.join(" · ") }}</span>
        <span class="import-difference__meta import-difference__times">
          <span v-for="time in times" :key="time">{{ time }}</span>
        </span>
        <span class="import-difference__meta">
          {{ t("importDifferences.differsIn", { fields: fieldNames }) }}
          <UiButton
            variant="link"
            size="sm"
            :aria-expanded="open"
            :aria-controls="open ? panelId : undefined"
            :aria-label="t('importDifferences.differenceActionOf', { action: toggleLabel, name })"
            @click="open = !open"
            >{{ toggleLabel }}</UiButton
          >
        </span>
      </template>
    </div>
    <fieldset class="import-difference__choice" :disabled="disabled">
      <UiSegmentedControl
        size="sm"
        :model-value="side"
        :options="sides"
        :label="t('importDifferences.chooseFor', { name })"
        @update:model-value="$event !== 'undecided' && emit('choose', $event)"
      />
      <span class="import-difference__meta import-difference__standing">{{ standing }}</span>
    </fieldset>
    <div v-if="row.link && shown.said" class="import-difference__fields">
      <ImportLinkCopies :link="row.link" :side="waitsFor ? 'undecided' : side" :times="linkTimes" :names="cardNames" />
    </div>
    <div v-else-if="open" :id="panelId" class="import-difference__fields">
      <ImportDifferenceField
        v-for="entry in row.fields"
        :key="entry.field"
        :table="row.table"
        :entry="entry"
        :side="waitsFor ? 'undecided' : side"
      />
    </div>
  </article>
</template>

<style scoped>
.import-difference {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3);
  border-bottom: 1px solid var(--border-muted);
}

.import-difference__text {
  display: grid;
  align-content: start;
  gap: 2px;
  min-width: 0;
}

.import-difference__title {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.import-difference__title > :first-child {
  flex: none;
}

.import-difference__name {
  display: grid;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.import-difference__meta {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.import-difference__times {
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--space-4);
}

.import-difference__choice {
  display: grid;
  align-content: start;
  justify-items: end;
  gap: var(--space-1);
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.import-difference__standing {
  max-width: 16rem;
  text-align: end;
}

.import-difference__fields {
  display: grid;
  grid-column: 1 / -1;
  gap: var(--space-3);
}

@media (max-width: 639px) {
  .import-difference {
    grid-template-columns: minmax(0, 1fr);
  }

  .import-difference__choice {
    justify-items: start;
  }

  .import-difference__standing {
    max-width: none;
    text-align: start;
  }
}
</style>
