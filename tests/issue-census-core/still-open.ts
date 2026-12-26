import { it } from "vitest";

/**
 * An acceptance criterion the product does not meet yet: passes while `body` fails on an assertion, and fails once
 * `body` passes or breaks for any other reason (a broken setup is no reproduction). `CENSUS_RED=1` runs it as it is.
 */
export function stillOpen(title: string, body: () => void): void {
  if (process.env["CENSUS_RED"] === "1") {
    it(title, body);
    return;
  }
  it(`still open: ${title}`, () => {
    try {
      body();
    } catch (error) {
      if (error instanceof Error && error.name === "AssertionError") return;
      throw error;
    }
    throw new Error("This criterion is met now; make it an ordinary test and update the issue.");
  });
}
