import { watch } from "vue";
import { storeToRefs } from "pinia";
import { usePreferencesStore } from "../stores/preferences";
import { intlLocale } from "../i18n";

export function useAppearance(): void {
  const { locale } = storeToRefs(usePreferencesStore());

  watch(locale, () => (document.documentElement.lang = intlLocale()), { immediate: true });
}
