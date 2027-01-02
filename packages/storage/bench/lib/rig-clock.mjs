import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

/** Milliseconds of the machine's monotonic clock: marks of two processes can be subtracted, and no clock change moves it. */
export const now = () => Number(process.hrtime.bigint()) / 1e6;

/** @param {number} ms */
export async function sleepUntil(ms) {
  for (let left = ms - now(); left > 0; left = ms - now()) await sleep(Math.ceil(left));
}
