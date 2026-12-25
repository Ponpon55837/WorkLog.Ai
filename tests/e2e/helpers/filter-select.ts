import type { Locator, Page } from "@playwright/test";

/** A list filter is a native select named by what it narrows; choose from it with `selectOption`. */
export function filterSelect(scope: Page | Locator, label: string): Locator {
  return scope.getByRole("combobox", { name: label, exact: true });
}
