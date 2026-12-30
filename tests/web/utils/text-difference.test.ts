import { describe, expect, it } from "vitest";
import { textDifference } from "../../../apps/web/src/utils/text-difference.js";

describe("textDifference", () => {
  it.each([
    ["", "", ["", "", "", ""]],
    ["same", "same", ["same", "", "", ""]],
    ["", "new", ["", "", "new", ""]],
    ["aa", "aaa", ["aa", "", "a", ""]],
    ["one two three", "one 2 three", ["one ", "two", "2", " three"]],
    ["x😀y", "x😁y", ["x", "😀", "😁", "y"]],
  ])("%j and %j", (local, file, [before, ofLocal, ofFile, after]) => {
    const difference = textDifference(local, file);
    expect(difference).toEqual({ before, local: ofLocal, file: ofFile, after });
    expect(difference.before + difference.local + difference.after).toBe(local);
    expect(difference.before + difference.file + difference.after).toBe(file);
  });
});
