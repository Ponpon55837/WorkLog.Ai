<script setup lang="ts">
import { PhWarningCircle, PhCheckCircle, PhInfo, PhX } from "@phosphor-icons/vue";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import UiButton from "./UiButton.vue";
import { useToast } from "../../composables/useToast";
import { t } from "../../i18n";
import { toastBottomOffset, type ToastObstacle } from "../../utils/toast-offset";

/** A pager can be scrolled away; the bars of a dialog, a panel or a reader cannot. */
const OBSTACLES = [
  { selector: ".ui-box__footer, .ui-dialog", weight: 1 },
  {
    selector:
      ".ui-dialog__header, .ui-dialog__footer, .ui-side-panel__header, .ui-side-panel__footer, [data-reader-bar]",
    weight: 2,
  },
] as const;

const icons = { default: PhInfo, success: PhCheckCircle, danger: PhWarningCircle } as const;

const { toasts, dismissToast, holdToast, releaseToast, runToastAction } = useToast();

const host = ref<HTMLElement | null>(null);
const bottomOffset = ref<number | null>(null);
// A dialog that opens while a toast is up puts its buttons under the toast; every dialog is a child of the body.
const dialogs = new MutationObserver(place);

/** What a person sees in the middle of the part in view: nothing under a panel or a dialog's backdrop is in the way. */
function isInView(element: HTMLElement, box: DOMRect): boolean {
  const middle = (start: number, end: number, limit: number) => (Math.max(0, start) + Math.min(limit, end)) / 2;
  const top = document
    .elementsFromPoint(middle(box.left, box.right, window.innerWidth), middle(box.top, box.bottom, window.innerHeight))
    .find((candidate) => !host.value?.contains(candidate));
  return element.contains(top ?? null);
}

function toastObstacles(): ToastObstacle[] {
  return OBSTACLES.flatMap(({ selector, weight }) =>
    [...document.querySelectorAll<HTMLElement>(selector)].flatMap((element) => {
      const box = element.getBoundingClientRect();
      return isInView(element, box)
        ? [{ left: box.left, right: box.right, top: box.top, bottom: box.bottom, weight }]
        : [];
    }),
  );
}

function place(): void {
  const element = host.value;
  if (!element || toasts.value.length === 0) {
    bottomOffset.value = null;
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const length = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
  const baseOffset = length("--shell-bottom-height") + length("--space-4");
  const rect = element.getBoundingClientRect();
  const offset = toastBottomOffset({
    obstacles: toastObstacles(),
    host: { left: rect.left, right: rect.right, height: rect.height },
    viewportHeight: window.innerHeight,
    baseOffset,
    gap: length("--space-2"),
  });
  bottomOffset.value = offset === baseOffset ? null : offset;
}

watch(
  () => toasts.value.length,
  () => nextTick(place),
);

onMounted(() => {
  window.addEventListener("resize", place);
  dialogs.observe(document.body, { childList: true });
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", place);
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
