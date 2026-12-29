import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

/** One sentence in each language a person can choose. */
export type LanguageText = Readonly<Record<DisplayLanguage, string>>;

/** Writes one sentence in each language; what it says is read before, once for both. */
export function inEachLanguage(write: (language: DisplayLanguage) => string): LanguageText {
  return { "zh-TW": write("zh-TW"), "en-US": write("en-US") };
}

/** An error a person reads at the command line. `message` is the zh-TW sentence, which MCP answers and logs carry. */
export class LanguageError extends Error {
  readonly #text: string | LanguageText;

  public constructor(text: string | LanguageText, options?: ErrorOptions) {
    super(typeof text === "string" ? text : text["zh-TW"], options);
    this.name = "LanguageError";
    this.#text = text;
  }

  public describe(language: DisplayLanguage): string {
    return typeof this.#text === "string" ? this.#text : this.#text[language];
  }

  /** The sentence, for another error that says the same. */
  public get text(): string | LanguageText {
    return this.#text;
  }
}

/** What any failure says to a person. */
export function describeError(error: unknown, language: DisplayLanguage): string {
  if (error instanceof LanguageError) return error.describe(language);
  return error instanceof Error ? error.message : String(error);
}
