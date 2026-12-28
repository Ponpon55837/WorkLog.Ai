import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

/** The shape of every text table: an entry without one of the two languages does not type-check. */
export type TextTable = Record<string, Record<DisplayLanguage, (...params: never[]) => string>>;
