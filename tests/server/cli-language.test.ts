import { afterEach, describe, expect, it } from "vitest";
import { cliTranscript, removeCliScenarioRoots } from "./cli-language-scenarios.js";

afterEach(removeCliScenarioRoots);

// The snapshot was written by the code before the language parameter existed, so it pins zh-TW byte for byte.
// Temporary and service paths are POSIX ones, so the fixed strings are too.
describe.skipIf(process.platform === "win32")("command line text by language", () => {
  it("writes zh-TW exactly as before", { timeout: 60_000 }, async () => {
    await expect(await cliTranscript("zh-TW")).toMatchFileSnapshot("./__golden__/cli-language-zh-TW.txt");
  });
});

// Han characters and the full-width punctuation that would give a Chinese sentence away.
const CHINESE = /[\p{Script=Han}，。：；！？（）「」、]/u;

describe.skipIf(process.platform === "win32")("command line text in en-US", () => {
  it("writes no Chinese", { timeout: 60_000 }, async () => {
    const transcript = await cliTranscript("en-US");
    expect(transcript.split("\n").filter((line) => CHINESE.test(line))).toEqual([]);
  });
});
