/*
 *   again ⟺ behind ∧ ¬gaveUp ∧ now < deadline       gaveUp ⟺ the catch-up met a file that cannot be written, not a busy one
 */
import { describe, expect, it } from "vitest";
import { writeWhenCurrent } from "../../packages/storage/src/projector/read-gate.js";
import { runReadUpkeep, type GaveUp } from "../../packages/storage/src/read-upkeep.js";
import { DatabaseSchemaChangedError } from "../../packages/storage/src/schema-write-gate.js";

const failure = (errcode: number) => Object.assign(new Error(`synthetic ${errcode}`), { errcode });
const BUSY = failure(5);
const FULL = failure(13);

/** Writes until the answer `behind(n)` of the n-th is false, on a clock that each catch-up moves by a second. */
function run(gaveUp: GaveUp, behind: (writes: number) => boolean) {
  let clock = 0;
  let writes = 0;
  const catchUp = () => {
    clock += 1_000;
    return { ahead: undefined, gaveUp };
  };
  const write = () => (writes += 1);
  const answered = () => writeWhenCurrent(catchUp, write, behind, () => clock);
  return { answered, count: () => writes };
}

describe("a write that found its projection behind", () => {
  it("is tried again until it is current", () => {
    expect(run(undefined, (writes) => writes < 3).answered()).toBe(3);
  });

  it("answers that it is behind once a try ends after five seconds", () => {
    expect(run(undefined, () => true).answered()).toBe(5);
  });

  it("is tried again after a catch-up that found the lock taken", () => {
    expect(run(BUSY, (writes) => writes < 3).answered()).toBe(3);
    expect(run(BUSY, () => true).answered()).toBe(5);
  });

  it("ends with the error of a catch-up that cannot write, after one try", () => {
    const { answered, count } = run(FULL, () => true);
    expect(answered).toThrow(FULL);
    expect(count()).toBe(1);
  });

  it("answers what the write answered when that is not behind, whatever the catch-up met", () => {
    expect(run(FULL, () => false).answered()).toBe(1);
  });
});

describe("what upkeep was given up on", () => {
  it.each([
    ["busy", BUSY],
    ["read-only", failure(8)],
    ["full disk", FULL],
    ["schema", new DatabaseSchemaChangedError()],
  ])("is told: %s", (_name, error) => {
    const gaveUp = runReadUpkeep(() => {
      throw error;
    });
    expect(gaveUp).toBe(error);
  });

  it("is nothing when it ran to its end, and a defect is thrown", () => {
    expect(runReadUpkeep(() => undefined)).toBeUndefined();
    expect(() =>
      runReadUpkeep(() => {
        throw failure(11);
      }),
    ).toThrow("synthetic 11");
  });
});
