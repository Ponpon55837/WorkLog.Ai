import { describe, expect, it } from "vitest";
import { isFirstDay } from "../../../apps/web/src/utils/system-health";

const now = Date.parse("2030-05-02T12:00:00.000Z");
const added = (createdAt: string) => ({ createdAt });

describe("isFirstDay", () => {
  it("is true only when every project was added within the last day", () => {
    expect(isFirstDay([], now)).toBe(true);
    expect(isFirstDay([added("2030-05-01T12:00:01.000Z"), added("2030-05-02T11:00:00.000Z")], now)).toBe(true);
    expect(isFirstDay([added("2030-05-01T12:00:00.000Z"), added("2030-05-02T11:00:00.000Z")], now)).toBe(false);
  });

  it("does not excuse the backup when a project is dated after now", () => {
    expect(isFirstDay([added("2030-05-03T00:00:00.000Z")], now)).toBe(false);
  });
});
