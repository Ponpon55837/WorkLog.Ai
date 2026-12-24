import { describe, expect, it } from "vitest";
import { databaseUsage } from "../../apps/server/src/cli-core.js";
import { DATABASE_COMMANDS } from "../helpers/lifecycle-entries.js";

describe("database commands and derived data", () => {
  it("classifies every db: command the CLI offers", () => {
    const offered = new Set(
      [...databaseUsage(false, undefined, "en-US").matchAll(/\bdb:([a-z-]+)/g)].map((match) => match[1]!),
    );
    expect([...offered].sort()).toEqual(Object.keys(DATABASE_COMMANDS).sort());
  });
});
