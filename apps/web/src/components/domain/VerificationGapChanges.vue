<script setup lang="ts">
import { computed } from "vue";
import type { VerificationUpdateRecord } from "@work-intelligence/core";
import { t } from "../../i18n";
import { verificationGapChange, type GapDeclaration } from "../../utils/verification-history";

/** What one Verification update did to the unverified scope; renders nothing when it left the scope alone. */
const props = defineProps<{ entry: VerificationUpdateRecord }>();
/** Held by the list, which drops rows out of view. */
const open = defineModel<boolean>("open", { default: false });

const change = computed(() => verificationGapChange(props.entry));
const itemsChanged = computed(() => change.value.added.length > 0 || change.value.removed.length > 0);
const declarationSentence = computed(() =>
  t("session.gapDeclarationChanged", {
    before: declarationName(change.value.before),
    after: declarationName(change.value.after),
  }),
);
const countSentence = computed(() => {
  const added = change.value.added.length;
  const removed = change.value.removed.length;
  if (added && removed) return t("session.gapsAddedAndRemoved", { added, removed });
  return added ? t("session.gapsAddedCount", { added }) : t("session.gapsRemovedCount", { removed });
});
const removedNote = computed(() => {
  // Before 1.8.0 a status other than passed or failed could not hold gaps, so those records lost them with it.
  const { status, gaps } = props.entry.resulting ?? {};
  const statusChanged = props.entry.previous?.status !== status;
  return statusChanged && gaps === undefined && status !== "passed" && status !== "failed"
    ? t("session.gapsClearedByStatusNote")
    : t("session.gapsRemovedNote");
});

function declarationName(declaration: GapDeclaration): string {
  if (declaration === "undeclared") return t("session.gapsUndeclared");
  return declaration === "none" ? t("session.gapsNone") : t("session.gapsListed");
}
</script>

<template>
  <details
    v-if="itemsChanged"
    class="gap-changes"
    data-testid="verification-gap-changes"
    :open="open"
    @toggle="open = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary>{{ countSentence }}</summary>
    <p v-if="change.before !== change.after" class="gap-changes__note">{{ declarationSentence }}</p>
    <template v-if="change.added.length">
      <p class="gap-changes__heading">{{ t("session.gapsAddedHeading") }}</p>
      <ul>
        <li v-for="(gap, index) in change.added" :key="index">
          <span class="gap-changes__mark gap-changes__mark--added" aria-hidden="true">+</span>
          <span class="gap-changes__text">{{ gap }}</span>
        </li>
      </ul>
    </template>
    <template v-if="change.removed.length">
      <p class="gap-changes__heading">{{ t("session.gapsRemovedHeading") }}</p>
      <p class="gap-changes__note">{{ removedNote }}</p>
      <ul>
        <li v-for="(gap, index) in change.removed" :key="index">
          <span class="gap-changes__mark" aria-hidden="true">−</span>
          <span class="gap-changes__text">{{ gap }}</span>
        </li>
      </ul>
    </template>
  </details>
  <p v-else-if="change.changed" class="gap-changes" data-testid="verification-gap-changes">
    {{ declarationSentence }}
  </p>
</template>

<style scoped>
.gap-changes {
  margin: 0;
  font-size: var(--text-sm);
}

.gap-changes summary {
  cursor: pointer;
}

.gap-changes p,
.gap-changes ul {
  margin: var(--space-1) 0 0;
}

.gap-changes ul {
  padding: 0;
  list-style: none;
}

.gap-changes li {
  display: flex;
  gap: var(--space-2);
}

.gap-changes__heading {
  font-weight: 600;
}

.gap-changes__note,
.gap-changes__mark {
  color: var(--fg-muted);
}

.gap-changes__mark--added {
  color: var(--attention);
}

.gap-changes__text {
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
