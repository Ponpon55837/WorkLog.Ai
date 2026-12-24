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

// packages/shared words this MCP runtime message itself; it is printed as received until that package follows the language.
const SHARED_MCP_RUNTIME_MESSAGE = "無法確認磁碟上的 MCP 建置；請重新連線 MCP 後再繼續。";

describe.skipIf(process.platform === "win32")("command line text in en-US", () => {
  it("writes no Chinese", { timeout: 60_000 }, async () => {
    const transcript = (await cliTranscript("en-US")).replaceAll(SHARED_MCP_RUNTIME_MESSAGE, "");
    expect(transcript.split("\n").filter((line) => /\p{Script=Han}/u.test(line))).toEqual([]);
  });
});
