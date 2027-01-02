<script setup lang="ts">
import { nextTick, ref, toRef, watch } from "vue";
import { PhX } from "@phosphor-icons/vue";
import { useBackdropClose } from "../../composables/useBackdropClose";
import { heldFocus } from "../../composables/useDialogSave";
import { useFocusTrap } from "../../composables/useFocusTrap";
import { t } from "../../i18n";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    size?: "sm" | "md" | "lg";
    /** A save is running: what it did not take along cannot be typed any more. `false` for a dialog that saves nothing. */
    saving: boolean;
    closesOnceSaved?: boolean;
    stacked?: boolean;
  }>(),
  { size: "md", closesOnceSaved: false, stacked: false },
);

const emit = defineEmits<{ close: [] }>();

const backdropListeners = useBackdropClose(requestClose);

const dialog = ref<HTMLElement | null>(null);
let giveFocusBack = (): void => undefined;

useFocusTrap(dialog, toRef(props, "open"), { onEscape: requestClose });

function heldOpen(): boolean {
  return props.saving && !props.closesOnceSaved;
}

function requestClose(): void {
  if (!heldOpen()) emit("close");
}

watch(
  () => props.saving,
  (saving) => {
    if (!saving) {
      void nextTick(giveFocusBack);
      return;
    }
    giveFocusBack = heldFocus();
    // WebKit goes on sending keys to a focused field that became inert.
    dialog.value?.querySelector<HTMLElement>(".ui-dialog__body :focus")?.blur();
  },
);
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-dialog">
      <div
        v-if="open"
        :class="['ui-dialog__backdrop', { 'ui-dialog__backdrop--stacked': stacked }]"
        v-on="backdropListeners"
      >
        <section
          ref="dialog"
          :class="['ui-dialog', `ui-dialog--${size}`]"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          tabindex="-1"
        >
          <!-- Dialog chrome must not introduce document banner/contentinfo landmarks. -->
          <div class="ui-dialog__header">
            <div class="ui-dialog__heading">
              <h2>{{ title }}</h2>
              <p v-if="description">{{ description }}</p>
            </div>
            <button
              type="button"
              class="ui-dialog__close"
              :aria-label="t('ui.closeDialog')"
              :disabled="heldOpen()"
              @click="requestClose"
            >
              <PhX :size="18" aria-hidden="true" />
            </button>
          </div>
          <div class="ui-dialog__body" :inert="saving"><slot /></div>
          <div v-if="$slots.footer" class="ui-dialog__footer"><slot name="footer" /></div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ui-dialog__backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: var(--bg-overlay);
}

.ui-dialog__backdrop--stacked {
  z-index: 55;
}

.ui-dialog {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: calc(100vh - var(--space-8));
  border: 1px solid var(--border);
  border-radius: var(--radius-outer);
  background: var(--bg-surface);
  box-shadow: var(--shadow-popover);
  outline: none;
}

.ui-dialog--sm {
  max-width: 440px;
}
.ui-dialog--md {
  max-width: 640px;
}
.ui-dialog--lg {
  max-width: 880px;
}

.ui-dialog__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4);
  border-bottom: 1px solid var(--border-muted);
}

.ui-dialog__heading h2 {
  color: var(--fg);
  font-size: var(--text-lg);
  font-weight: 600;
}

.ui-dialog__heading p {
  margin-top: var(--space-1);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-dialog__close {
  display: inline-flex;
  padding: var(--space-1);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg-muted);
}

.ui-dialog__close:hover:not(:disabled) {
  background: var(--bg-muted);
  color: var(--fg);
}

.ui-dialog__body {
  flex: 1;
  min-height: 0;
  padding: var(--space-4);
  overflow-y: auto;
}

.ui-dialog__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--border-muted);
}

.ui-dialog-enter-active {
  transition: opacity var(--duration-fast) var(--ease-out);
}

.ui-dialog-leave-active {
  transition: opacity var(--duration-instant) var(--ease-standard);
}

/* The dialog itself pops in slightly as the backdrop fades. */
.ui-dialog-enter-active .ui-dialog {
  animation: wi-pop-in var(--duration-base) var(--ease-out);
}

.ui-dialog-enter-from,
.ui-dialog-leave-to {
  opacity: 0;
}
</style>
