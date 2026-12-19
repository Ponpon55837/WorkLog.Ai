// rt-675e L-3: a fact has one place. Between the core Skill and the two texts read with it on every task (the contract
// index and the finalize contract), no run of words is written twice. The reading budgets catch a repeat only while
// they happen to be full; this compares the texts themselves.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/** The longest run two of these texts may share: a tool name with its nearest words, not a rule. */
const LONGEST_SHARED_RUN = 6;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const INDEX_URI = "work-intelligence://agent/tool-contracts";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

/** The longest run of words both lists hold: the classic longest-common-substring table, O(|a|·|b|) time, one row. */
export function longestSharedRun(a: readonly string[], b: readonly string[]): string[] {
  let best = 0;
  let endsAt = 0;
  let row = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    const next = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] !== b[j - 1]) continue;
      next[j] = row[j - 1]! + 1;
      if (next[j]! > best) {
        best = next[j]!;
        endsAt = i;
      }
    }
    row = next;
  }
  return a.slice(endsAt - best, endsAt);
}

it("the core Skill, the contract index and the finalize contract share no rule written twice [L-3]", async () => {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "duplicates-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => client.close(),
    () => store.close(),
  );
  const read = async (uri: string) =>
    ((await client.readResource({ uri })).contents as Array<{ text?: string }>)[0]?.text ?? "";
  const texts = {
    core: readFileSync(resolve(root, ".agents/skills/work-intelligence/SKILL.md"), "utf8"),
    index: await read(INDEX_URI),
    finalize: await read(`${INDEX_URI}/work_finalize_session`),
  };
  // The finalize contract's JSON schema repeats field names by design; the rules are in its prose.
  const prose = (text: string) => text.replace(/```[\s\S]*?```/g, " ");
  const shared: Record<string, string> = {};
  for (const [left, right] of [
    ["core", "index"],
    ["core", "finalize"],
    ["index", "finalize"],
  ] as const) {
    const run = longestSharedRun(wordsOf(prose(texts[left])), wordsOf(prose(texts[right])));
    shared[`${left}/${right}`] = run.join(" ");
    expect(run.length, `${left} and ${right} both say: ${run.join(" ")}`).toBeLessThanOrEqual(LONGEST_SHARED_RUN);
  }
  if (process.env.ADV675_SHOW) console.log(JSON.stringify(shared, null, 1));
  // The comparison itself: a sentence written in two of them is found.
  expect(
    longestSharedRun(wordsOf("x Reword an item in place when updating y"), wordsOf("a reword an item in place b")),
  ).toEqual(["reword", "an", "item", "in", "place"]);
});
