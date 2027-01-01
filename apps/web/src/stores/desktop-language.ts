import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { mayDiscard } from "../composables/useDraftGuard";
import { useWrite } from "./api-write";
import { useDraftsStore } from "./drafts";
import { usePreferencesStore } from "./preferences";
import { useSystemStatusStore } from "./system-status";
import type { Locale } from "../i18n";

function toLocale(shellLocale: "zh-TW" | "en"): Locale {
  return shellLocale === "en" ? "en-US" : "zh-TW";
}

/** The App's language is adopted when the status reports it, never written back; a language picked here is handed to the App. */
export const useDesktopLanguageStore = defineStore("desktop-language", () => {
  const preferencesStore = usePreferencesStore();
  const systemStatusStore = useSystemStatusStore();
  const draftsStore = useDraftsStore();
  /** What the App reported while a draft was open: the page remounts in another language, and takes the draft with it. */
  const waiting = ref<Locale>();
  const setLanguageMutation = useWrite("setDesktopLanguage", {
    send: (write, shellLocale: "zh-TW" | "en") => write(shellLocale),
  });

  const desktop = computed(() => systemStatusStore.systemStatus?.desktop);
  const appLocale = computed(() => desktop.value?.language?.locale);

  // Watches the App's reported value, not the page's locale, so a user pick never gets overwritten by a stale status.
  watch(
    appLocale,
    (reported) => {
      if (reported) waiting.value = toLocale(reported);
    },
    { immediate: true },
  );

  watch(
    () => (draftsStore.unsaved ? undefined : waiting.value),
    (next) => {
      if (!next) return;
      waiting.value = undefined;
      preferencesStore.locale = next;
    },
    { immediate: true },
  );

  async function changeLocale(next: Locale): Promise<void> {
    // The language already shown remounts nothing; picking it still answers what the App is waiting to change to.
    if (next !== preferencesStore.locale) {
      if (!(await mayDiscard(draftsStore.unsaved))) return;
      draftsStore.discardAll();
    }
    waiting.value = undefined;
    preferencesStore.locale = next;
    if (!desktop.value?.managed) return;
    try {
      await setLanguageMutation.mutateAsync(next === "en-US" ? "en" : "zh-TW");
    } catch {
      // The local change stands; the App keeps its own language until the next successful pick.
    }
  }

  return { loadStatus: systemStatusStore.loadForLanguage, changeLocale };
});
