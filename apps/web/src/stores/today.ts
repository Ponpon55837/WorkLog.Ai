import { defineStore } from "pinia";
import { onScopeDispose, ref } from "vue";
import { toDateInputValue } from "../utils/format";

/** The one local calendar day (`YYYY-MM-DD`) every screen reads as today. */
export const useTodayStore = defineStore("today", () => {
  const today = ref("");
  let midnight: ReturnType<typeof setTimeout> | undefined;

  /** Reads the clock now. A click must use this: the timer of a sleeping or background tab can be late. */
  function refresh(): string {
    const now = new Date();
    today.value = toDateInputValue(now);
    clearTimeout(midnight);
    // Without a page (server rendering) there is nothing to keep up to date.
    if (typeof window !== "undefined") {
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnight = setTimeout(refresh, next.getTime() - now.getTime());
    }
    return today.value;
  }

  refresh();
  if (typeof window !== "undefined") {
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
  }
  onScopeDispose(() => {
    clearTimeout(midnight);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    }
  });

  return { today, refresh };
});
