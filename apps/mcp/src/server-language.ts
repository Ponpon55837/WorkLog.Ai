import { processLanguage, type DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

let language: DisplayLanguage | undefined;

/** The language of this MCP server process: read when the first text needs it, then kept. */
export function serverLanguage(): DisplayLanguage {
  language ??= processLanguage();
  return language;
}
