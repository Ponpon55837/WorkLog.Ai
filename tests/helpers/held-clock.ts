import { vi } from "vitest";

/**
 * Holds the clock of `performance.now()` still, and of `Date` unless told otherwise, until `vi.useRealTimers()`. A read
 * or a finalize catches its projections up for a limited time and then says it is behind, so on a real clock a slow
 * machine changes the answer. For tests about anything but that limit: one that needs time to pass moves its own clock.
 */
export function holdClock(toFake: Array<"Date" | "performance"> = ["Date", "performance"]): void {
  vi.useFakeTimers({ toFake });
}
