import { nextTick, onBeforeUnmount, ref, watch, type Ref } from "vue";
import { pushKeyLayer, removeKeyLayer, type KeyLayer } from "./useFocusTrap";

type Align = "start" | "end";

/** Teleported to <body> with `position: fixed`, so an `overflow: hidden` Box never clips it. */
export function usePopover(options: { align?: Ref<Align> | Align; width?: number } = {}) {
  const open = ref(false);
  const trigger = ref<HTMLElement | null>(null);
  const panel = ref<HTMLElement | null>(null);
  const style = ref<Record<string, string>>({});
  const gutter = 8;

  function align(): Align {
    const value = options.align;
    return typeof value === "string" ? value : (value?.value ?? "start");
  }

  function position(): void {
    const anchor = trigger.value?.getBoundingClientRect();
    if (!anchor) {
      return;
    }
    const width = Math.min(options.width ?? panel.value?.offsetWidth ?? 260, window.innerWidth - gutter * 2);
    // Its whole height: a panel already held to less than that scrolls inside.
    const height = panel.value ? panel.value.scrollHeight + panel.value.offsetHeight - panel.value.clientHeight : 0;
    const preferredLeft = align() === "end" ? anchor.right - width : anchor.left;
    const left = Math.min(Math.max(gutter, preferredLeft), window.innerWidth - width - gutter);
    const below = anchor.bottom + 4;
    const bottom = window.innerHeight - gutter;
    const preferredTop = below + height > bottom && anchor.top - height - 4 > gutter ? anchor.top - height - 4 : below;
    // Fitting neither under nor over its trigger, it moves up as far as it needs to, and past that it scrolls.
    const top = Math.max(gutter, Math.min(preferredTop, bottom - height));
    style.value = {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      maxHeight: `${bottom - top}px`,
      overflowY: "auto",
    };
  }

  function handlePointer(event: PointerEvent): void {
    const target = event.target as Node;
    if (!panel.value?.contains(target) && !trigger.value?.contains(target)) {
      close();
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      close();
      trigger.value?.focus();
    }
  }

  // No element: an open popover answers Esc wherever the target is, unless a layer above holds it.
  const layer: KeyLayer = { onKeydown: handleKeydown, outside: true };

  function listen(active: boolean): void {
    if (active) {
      document.addEventListener("pointerdown", handlePointer, true);
      pushKeyLayer(layer);
      window.addEventListener("resize", position);
      window.addEventListener("scroll", position, true);
    } else {
      document.removeEventListener("pointerdown", handlePointer, true);
      removeKeyLayer(layer);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    }
  }

  function toggle(): void {
    open.value = !open.value;
  }

  function close(): void {
    open.value = false;
  }

  watch(open, async (value) => {
    listen(value);
    if (value) {
      await nextTick();
      position();
      await nextTick();
      position();
    }
  });

  onBeforeUnmount(() => listen(false));

  return { open, trigger, panel, style, toggle, close, position };
}
