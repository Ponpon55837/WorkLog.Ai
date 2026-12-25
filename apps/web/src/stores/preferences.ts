import { defineStore } from "pinia";
import { ref, watch } from "vue";
import { EDITOR_PROTOCOLS, type EditorProtocol } from "../utils/code-links";
import { detectLocale, isLocale, locale as activeLocale, type Locale } from "../i18n";

const EDITOR_KEY = "work-intelligence:editor";
const LOCALE_KEY = "work-intelligence:locale";

/** Browser storage can be missing or blocked (private windows, previews); the preference then lasts one visit. */
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Blocked storage only means the preference lasts one visit.
  }
}

function readEditor(): EditorProtocol {
  const stored = readStored(EDITOR_KEY);
  return (EDITOR_PROTOCOLS as readonly string[]).includes(stored ?? "") ? (stored as EditorProtocol) : "none";
}

function readLocale(): Locale {
  const stored = readStored(LOCALE_KEY);
  if (isLocale(stored)) return stored;
  // Legacy stored value: English used to be saved as "en".
  if (stored === "en") return "en-US";
  return detectLocale(typeof navigator === "undefined" ? undefined : navigator.languages);
}

export const usePreferencesStore = defineStore("preferences", () => {
  const editor = ref<EditorProtocol>(readEditor());
  // The i18n module owns the locale ref so pure utils can translate; the store only persists it.
  const locale = activeLocale;
  locale.value = readLocale();
  watch(editor, (value) => writeStored(EDITOR_KEY, value));
  watch(locale, (value) => writeStored(LOCALE_KEY, value));

  function $reset(): void {
    editor.value = "none";
    locale.value = "zh-TW";
  }

  return { editor, locale, $reset };
});
