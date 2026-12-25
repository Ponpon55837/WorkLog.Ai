import type { RepairApi } from "@work-intelligence/desktop-core";
import {
  LANGUAGE_CHOICES,
  languageChoiceLabel,
  type LanguageMessages,
  type RepairLanguageSection,
} from "@work-intelligence/desktop-core/shell/language-i18n";
import { element, hint, section } from "./dom.js";

let pending = false;
let failed = false;

interface LanguageViewHost {
  readonly api: RepairApi;
  readonly text: LanguageMessages;
  readonly rerender: () => void;
  readonly refresh: () => void;
}

async function change(host: LanguageViewHost, preference: RepairLanguageSection["preference"]): Promise<void> {
  if (pending) return;
  pending = true;
  failed = false;
  host.rerender();
  try {
    failed = !(await host.api.setLanguage(preference)).ok;
  } catch {
    failed = true;
  }
  pending = false;
  host.refresh();
  host.rerender();
}

export function languageSection(host: LanguageViewHost, language: RepairLanguageSection): HTMLElement {
  const { text } = host;
  const select = element(
    "select",
    { className: "select" },
    LANGUAGE_CHOICES.map((choice) => {
      const option = element("option", { text: languageChoiceLabel(text, choice, language.systemLocale) });
      option.value = choice;
      option.selected = language.preference === choice;
      return option;
    }),
  );
  select.dataset.id = "language";
  select.disabled = pending;
  select.addEventListener("change", () => {
    const choice = LANGUAGE_CHOICES.find((entry) => entry === select.value);
    if (choice) void change(host, choice);
  });
  const field = element("label", { className: "field" }, [
    element("span", { className: "field-label", text: text.label }),
    select,
  ]);
  const card = section(text.heading, hint(text.intro), field, ...(failed ? [hint(text.failed)] : []));
  card.id = "language-section";
  return card;
}
