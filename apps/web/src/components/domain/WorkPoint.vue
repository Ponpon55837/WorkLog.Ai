<script setup lang="ts">
import { computed } from "vue";
import type { NextStepStatus } from "@work-intelligence/core";
import type { IconComponent } from "../ui/types";
import { nextStepStatusVisual } from "../../utils/status";
import NextStepStatusLabel from "./NextStepStatusLabel.vue";

/** One point of a record's sections; a next step still to do is told by its empty square, any other end in words. */
const props = defineProps<{ icon: IconComponent; tone?: "attention" | "danger"; status?: NextStepStatus }>();

const waiting = computed(() => props.status?.status === "pending");
</script>

<template>
  <div class="reader-point">
    <component :is="icon" :size="16" :class="tone && `is-${tone}`" aria-hidden="true" />
    <div>
      <slot /><span v-if="waiting" class="sr-only">{{ nextStepStatusVisual.pending.label }}</span
      ><NextStepStatusLabel v-else-if="status" :status="status" />
    </div>
  </div>
</template>
