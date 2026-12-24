/** Types for the apps that import the plain .mjs (scripts/build-plugin.mjs leaves this file out). */
export type DisplayLanguage = "zh-TW" | "en-US";

export function isDisplayLanguage(value: unknown): value is DisplayLanguage;
export function readDisplayLanguage(environment?: Record<string, string | undefined>): DisplayLanguage | undefined;
export function writeDisplayLanguage(
  language: DisplayLanguage,
  environment?: Record<string, string | undefined>,
): boolean;
export function systemLanguage(): DisplayLanguage;
export function processLanguage(environment?: Record<string, string | undefined>): DisplayLanguage;
