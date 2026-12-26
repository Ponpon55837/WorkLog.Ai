import type { Browser, Page } from "@playwright/test";
import type { Measured } from "./compare.mjs";

export const AGREED_FILE: string;
export function agreedData(browser: Browser): Promise<{ main: unknown; graph: unknown }>;
export function measureAgreed(
  browser: Browser,
  shot?: (page: Page, screen: string) => Promise<unknown>,
): Promise<Measured>;
export function measureProduct(
  browser: Browser,
  urls: (screen: string) => string,
  options?: {
    shot?: (page: Page, screen: string) => Promise<unknown>;
    mutate?: string;
    before?: (screen: string) => Promise<unknown>;
  },
): Promise<{ result: Measured; missed: string[] }>;
