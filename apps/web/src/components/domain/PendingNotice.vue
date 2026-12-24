<script setup lang="ts">
import { computed } from "vue";
import type { PendingReason } from "@work-intelligence/core";
import UiFlash from "../ui/UiFlash.vue";
import { t } from "../../i18n";

/** Says why an answer read from a derived index may not reflect the records yet. */
const props = defineProps<{ reason: PendingReason }>();

const tone = computed(() => (props.reason === "behind" || props.reason === "rebuilding" ? "accent" : "attention"));
const text = computed(
  () =>
    ({
      behind: t("common.indexBehind"),
      rebuilding: t("common.indexRebuilding"),
      skipped: t("common.indexSkipped"),
      newer_version: t("common.indexNewerVersion"),
    })[props.reason],
);
</script>

<template>
  <UiFlash :tone="tone" data-testid="pending-notice">{{ text }}</UiFlash>
</template>
