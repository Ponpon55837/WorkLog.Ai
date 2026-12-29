<script setup lang="ts">
import { PhWarningCircle, PhCheckCircle, PhInfo, PhX } from "@phosphor-icons/vue";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import UiButton from "./UiButton.vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useToast } from "../../composables/useToast";
import { t } from "../../i18n";
import { toastBottomOffset } from "../../utils/toast-offset";

const icons = { default: PhInfo, success: PhCheckCircle, danger: PhWarningCircle } as const;

const { toasts, dismissToast, holdToast, releaseToast, runToastAction } = useToast();
const desktop = useMediaQuery("(min-width: 640px)");

const host = ref<HTMLElement | null>(null);
const bottomOffset = ref<number | null>(null);
// A dialog that opens while a toast is up puts its buttons under the toast; every dialog is a child of the body.
const dialogs = new MutationObserver(placeAboveFooters);

function placeAboveFooters(): void {
  const element = host.value;
  if (!element || !desktop.value || toasts.value.length === 0) {
    bottomOffset.value = null;
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const baseOffset = parseFloat(style.getPropertyValue("--space-4")) || 16;
  const gap = parseFloat(style.getPropertyValue("--space-2")) || 8;
  const rect = element.getBoundingClientRect();
  const obstacles = [...document.querySelectorAll<HTMLElement>(".ui-box__footer, .ui-dialog__footer")].map((footer) =>
    footer.getBoundingClientRect(),
  );
  const offset = toastBottomOffset({
    obstacles,
    host: { left: rect.left, right: rect.right, height: rect.height },
    viewportHeight: window.innerHeight,
    baseOffset,
    gap,
  });
  bottomOffset.value = offset === baseOffset ? null : offset;
}

watch([() => toasts.value.length, desktop], () => nextTick(placeAboveFooters));

onMounted(() => {
  window.addEventListener("resize", placeAboveFooters);
  dialogs.observe(document.body, { childList: true });
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", placeAboveFooters);
  dialogs.disconnect();
});
</script>

<template>
  <div
    ref="host"
    class="ui-toast-host"
    :style="bottomOffset === null ? undefined : { bottom: `${bottomOffset}px` }"
    aria-live="polite"
    aria-atomic="false"
  >
    <TransitionGroup name="ui-toast">
      <div
        v-for="toast in toasts"
        :key="toast.id"
        :class="['ui-toast', `ui-toast--${toast.tone}`]"
        role="status"
        @mouseenter="holdToast(toast.id, 'hover')"
        @mouseleave="releaseToast(toast.id, 'hover')"
        @focusin="holdToast(toast.id, 'focus')"
        @focusout="releaseToast(toast.id, 'focus')"
      >
        <component :is="icons[toast.tone]" :size="18" class="ui-toast__icon" aria-hidden="true" />
        <span class="ui-toast__message">{{ toast.message }}</span>
        <UiButton v-if="toast.action" class="ui-toast__action" size="sm" @click="runToastAction(toast.id)">{{
          toast.action.label
        }}</UiButton>
        <button
          type="button"
          class="ui-toast__close"
          :aria-label="t('ui.dismissNotification')"
          @click="dismissToast(toast.id)"
        >
          <PhX :size="16" aria-hidden="true" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.ui-toast-host {
  position: fixed;
  right: var(--space-4);
  bottom: calc(var(--shell-bottom-height) + var(--space-4));
  z-index: 80;
  display: grid;
  gap: var(--space-2);
  width: min(400px, calc(100vw - var(--space-8)));
  pointer-events: none;
}

.ui-toast {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  box-shadow: var(--shadow-popover);
  color: var(--fg);
  font-size: var(--text-sm);
  pointer-events: auto;
}

.ui-toast__icon {
  margin-top: 2px;
  color: var(--accent);
}
.ui-toast--success .ui-toast__icon {
  color: var(--success);
}
.ui-toast--danger .ui-toast__icon {
  color: var(--danger);
}
.ui-toast--danger {
  border-color: var(--danger-border);
}

.ui-toast__message {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ui-toast__action {
  flex: 0 0 auto;
  margin-block: -2px;
}

.ui-toast__close {
  display: inline-flex;
  padding: 2px;
  border: 0;
  background: none;
  color: var(--fg-muted);
}

.ui-toast-enter-active {
  transition:
    opacity var(--duration-base) var(--ease-out),
    transform var(--duration-base) var(--ease-out);
}

.ui-toast-leave-active {
  transition:
    opacity var(--duration-fast) var(--ease-standard),
    transform var(--duration-fast) var(--ease-standard);
}

/* Remaining toasts slide into the freed space. */
.ui-toast-move {
  transition: transform var(--duration-base) var(--ease-out);
}

.ui-toast-enter-from,
.ui-toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
