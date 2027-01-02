// A code of an answer is looked up alone: each line of a table that says what to do about one is read without the others.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const CONTRACTS = "work-intelligence://agent/tool-contracts";
const GUIDES = fileURLToPath(new URL("../../.agents/skills/work-intelligence/references/", import.meta.url));

/** A line of a table, or the line in brackets above one that holds for all of it. */
const OF_TABLE = /^- `?\w+`?(?:, `?\w+`?)*: |^`\w+`.*\):$/u;
/** Words that only another line or another place explains. */
const ELSEWHERE =
  /\b(?:the same (?:tool|call|one|way)|same tool|same as|(?:as|see|like) (?:the )?(?:above|below|before|previous)|fix as|ditto|likewise)\b/iu;
/** A call that is asked for without the name of its tool. What the line itself names before or after it will do. */
const CALL =
  /\b(?:finalize|resend|resubmit|call|save|link|update) (?:it |them |this |one )?(?:again|with|from|the|via|once)\b/iu;
const TOOL = /\bwork_[a-z_]+|`tool`/u;

const isUnclear = (line: string): boolean => ELSEWHERE.test(line) || (CALL.test(line) && !TOOL.test(line));
const tableLines = (text: string): string[] => text.split("\n").filter((line) => OF_TABLE.test(line));

it("says what to do about each code in its own line, with the whole name of the tool", async () => {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "agent-code-tables-test", version: "1.0.0" });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(theirs), client.connect(ours)]);
  const read = async (uri: string) =>
    (await client.readResource({ uri })).contents.map((part) => ("text" in part ? part.text : "")).join("\n");
  const operations = [...(await read(CONTRACTS)).matchAll(/^- (work_\w+)/gmu)].map(([, name]) => name!);
  const texts = new Map(readdirSync(GUIDES).map((name) => [name, readFileSync(`${GUIDES}${name}`, "utf8")]));
  for (const name of operations) texts.set(name, await read(`${CONTRACTS}/${name}`));
  await client.close();
  store.close();

  const lines = [...texts].flatMap(([name, text]) => tableLines(text).map((line) => [name, line] as const));
  expect(operations.length).toBeGreaterThan(50);
  expect(lines.filter(([name]) => name === "work_finalize_session").length).toBeGreaterThan(40);
  expect(lines.filter(([, line]) => isUnclear(line))).toEqual([]);
});

it("finds a line that only another one explains, and a call without its tool", () => {
  for (const line of [
    "- verification_missing: the same tool { sessionId, verification }",
    "- gaps_without_next_steps: same call as above, with nextSteps",
    "- summary_sections_missing: see above",
    "- complete_start_record: finalize again, same key",
    "- sections_unreadable: tell the user, then save the whole page",
    "`timestampWarnings` (fix as started_at_missing):",
    "`rejected` (fix, then resend with the same key):",
  ]) {
    expect(tableLines(line), line).toEqual([line]);
    expect(isUnclear(line), line).toBe(true);
  }
  expect(isUnclear("- complete_start_record: work_finalize_session again, same idempotencyKey")).toBe(false);
  expect(isUnclear("- already_completed: nothing to do")).toBe(false);
});
