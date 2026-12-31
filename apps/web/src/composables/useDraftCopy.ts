import { ref } from "vue";
import { useClipboard } from "./useClipboard";
import { useToast } from "./useToast";
import { t } from "../i18n";

/** Copies an editor's draft as text; without a clipboard `copyFallback` holds the text to select by hand. */
export function useDraftCopy(draftText: () => string) {
  const { showToast } = useToast();
  const copyFallback = ref("");

  async function copyDraft(): Promise<void> {
    const text = draftText();
    try {
      await useClipboard().copyText(text);
      copyFallback.value = "";
      showToast(t("knowledge.draftCopied"), "success");
    } catch {
      copyFallback.value = text;
    }
  }

  function selectAll(event: Event): void {
    (event.target as HTMLTextAreaElement).select();
  }

  return { copyFallback, copyDraft, selectAll };
}
