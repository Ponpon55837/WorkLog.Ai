<script setup lang="ts">
import { PhCornersIn, PhCornersOut } from "@phosphor-icons/vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderFull } from "../../composables/useReaderDock";
import UiIconButton from "../ui/UiIconButton.vue";
import { t } from "../../i18n";

/** The toolbar button of any reader F works on. */
const full = useReaderFull();
const wide = useMediaQuery("(min-width: 768px)");
</script>

<template>
  <UiIconButton
    v-if="wide"
    data-repeat="full"
    :icon="full ? PhCornersIn : PhCornersOut"
    :label="full ? t('session.exitFullPage') : t('session.fullPage')"
    size="sm"
    aria-keyshortcuts="F"
    @click="full = !full"
  />
</template>
