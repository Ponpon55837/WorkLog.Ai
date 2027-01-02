import { nextTick } from "vue";

export async function focusPlace(list: HTMLElement | null, selector: string, index: number): Promise<void> {
  await nextTick();
  const places = [...(list?.querySelectorAll<HTMLElement>(selector) ?? [])];
  places[Math.min(index, places.length - 1)]?.focus();
}
