import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import type { Measured } from "./compare.mjs";
import type { Mutant } from "./mutants.mjs";
import type { AgreedNames, ProductValues } from "./data-layer.mjs";

export const AGREED_FILE: string;
export function agreedData(browser: Browser): Promise<{ main: unknown; graph: unknown }>;
export function agreedNames(browser: Browser): Promise<AgreedNames>;
export function measureAgreed(
  browser: Browser,
  shot?: (page: Page, screen: string) => Promise<unknown>,
  values?: ProductValues,
): Promise<Measured>;
export function measureProduct(
  browser: Browser,
  urls: (screen: string) => string,
  options?: {
    shot?: (page: Page, screen: string) => Promise<unknown>;
    view?: BrowserContextOptions;
  },
): Promise<{ result: Measured; missed: string[] }>;
export function measureMutants(
  browser: Browser,
  urls: (screen: string) => string,
  mutants: Mutant[],
): Promise<Array<{ name: string; screen: string; result: unknown; after: unknown }>>;
/** What does not fit on each screen in English at one width. */
export function measureEnglish(browser: Browser, urls: (screen: string) => string, width: number): Promise<string[]>;
