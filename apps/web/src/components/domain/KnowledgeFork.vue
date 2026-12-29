<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch, watchEffect } from "vue";
import { storeToRefs } from "pinia";
import { PhArchive, PhChecks } from "@phosphor-icons/vue";
import type { KnowledgeRecord } from "@work-intelligence/core";
import KnowledgeForkRule from "./KnowledgeForkRule.vue";
import UiButton from "../ui/UiButton.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiFlash from "../ui/UiFlash.vue";
import { useKnowledgeActions } from "../../composables/useKnowledge";
import { useToast } from "../../composables/useToast";
import { useKnowledgeForkStore, type ForkTarget } from "../../stores/knowledge-fork";
import { t } from "../../i18n";

/** The rules that all replaced one item and all hold, for the person who decides whether they stay side by side. */
const props = defineProps<{
  projectId: string;
  knowledgeId: string;
  /** Shows nothing unless there is something to decide, where the replaced item itself is the record on screen. */
  onlyOpen?: boolean;
}>();

const store = useKnowledgeForkStore();
const { answer, fork, error, changed, keepError, keeping } = storeToRefs(store);
const { setKnowledgeStatus } = useKnowledgeActions();

const notice = useTemplateRef<HTMLElement>("notice");
const archiving = ref("");

const busy = computed(() => keeping.value || archiving.value !== "");
const hidden = computed(() => props.onlyOpen && !fork.value?.open && !changed.value && !error.value);

let own: ForkTarget | null = null;

/** Rules settled elsewhere take their reminder along, and with it the notice on this screen. */
function tellChanged(): void {
  if (!fork.value?.open) useToast().showToast(t("knowledge.fork.nothingSaved"));
}

async function keepAll(): Promise<void> {
  const decision = await store.keepAll();
  if (decision === "go") useToast().showToast(t("knowledge.fork.kept"), "success");
  else if (decision === "changed") tellChanged();
}

async function archive(rule: KnowledgeRecord): Promise<void> {
  archiving.value = rule.id;
  const decision = await store.stillAsShown();
  if (decision === "go") await setKnowledgeStatus(rule, "archived");
  else if (decision === "changed") tellChanged();
  archiving.value = "";
}

watchEffect(() => {
  own = { projectId: props.projectId, knowledgeId: props.knowledgeId };
  store.show(own);
});
// The button that was pressed can be far below what is said at the top.
watch(changed, () => notice.value?.scrollIntoView({ block: "center" }), { flush: "post" });
onBeforeUnmount(() => store.leave(own));
</script>

<template>
  <section v-if="!hidden" class="fork" data-testid="knowledge-fork" aria-live="polite">
    <UiFlash v-if="error" tone="danger"
      >{{ error
      }}<template #actions
        ><UiButton size="sm" @click="store.retry()">{{ t("common.retry") }}</UiButton></template
      ></UiFlash
    >
    <p v-else-if="!answer" class="fork__note">{{ t("attention.loadingShort") }}</p>
    <p v-else-if="!fork" class="fork__note">
      {{ t(answer.kind === "off" ? "attention.scopeSkipped" : "attention.detail.gone") }}
    </p>
    <template v-else>
      <div v-if="changed" ref="notice" class="fork__changed" data-testid="knowledge-fork-changed">
        <UiFlash tone="attention">{{ t("knowledge.fork.changed") }}</UiFlash>
      </div>
      <h3 class="fork__title">{{ t("knowledge.fork.title", { count: fork.rules.length }) }}</h3>
      <p class="fork__note">{{ t(fork.open ? "knowledge.fork.explain" : "knowledge.fork.settled") }}</p>
      <ul class="fork__rules">
        <li v-for="rule in fork.rules" :key="rule.id">
          <KnowledgeForkRule :rule="rule">
            <template v-if="fork.open" #actions>
              <UiButton
                size="sm"
                :icon="PhArchive"
                :loading="archiving === rule.id"
                :disabled="busy"
                :aria-label="t('knowledge.fork.archiveNamed', { title: rule.title })"
                @click="archive(rule)"
                >{{ t("knowledge.fork.archive") }}</UiButton
              >
            </template>
          </KnowledgeForkRule>
        </li>
      </ul>
      <template v-if="fork.open">
        <UiFlash v-if="keepError" tone="danger">{{ keepError }}</UiFlash>
        <UiButton variant="primary" :icon="PhChecks" :loading="keeping" :disabled="busy" @click="keepAll">{{
          t("knowledge.fork.keepAll", { count: fork.rules.length })
        }}</UiButton>
      </template>
      <UiDisclosure v-if="!onlyOpen" class="fork__replaced" flat heading :title="t('knowledge.fork.replaced')">
        <KnowledgeForkRule :rule="fork.replaced" />
      </UiDisclosure>
    </template>
  </section>
</template>

<style scoped>
.fork {
  display: grid;
  justify-items: start;
  gap: var(--space-4);
  width: 100%;
}

.fork__title,
.fork__note {
  margin: 0;
}

.fork__title {
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.5;
}

.fork__note {
  color: var(--fg-muted);
  line-height: 1.6;
}

.fork__rules {
  display: grid;
  gap: var(--space-3);
  width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
}

.fork__changed,
.fork__replaced {
  width: 100%;
}
</style>
