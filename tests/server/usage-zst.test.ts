import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildUsageResponse } from "../../apps/server/src/usage-response.js";
import { runUsageScan } from "../../apps/server/src/usage-scan.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ROOT = "/home/fictional/project-x";
const text =
  [
    { timestamp: "2026-02-01T12:00:00Z", type: "session_meta", payload: { id: ID, cwd: ROOT, source: "cli" } },
    {
      timestamp: "2026-02-01T12:00:01Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10, total_tokens: 110 },
          last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10, total_tokens: 110 },
        },
      },
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n") + "\n";

let base = "";

beforeAll(() => {
  base = makeTemporaryDirectory("wi-usage-scan-zst-");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("runUsageScan with compressed Codex rollouts", () => {
  it.each([false, true])("counts a rollout once (compressed: %s)", async (compressed) => {
    const codex = join(base, compressed ? "zst" : "plain", "2026", "02", "01");
    mkdirSync(codex, { recursive: true });
    const name = `rollout-2026-02-01T12-00-00-${ID}.jsonl`;
    writeFileSync(
      join(codex, compressed ? `${name}.zst` : name),
      compressed ? zstdCompressSync(Buffer.from(text)) : text,
    );
    const outcome = await runUsageScan(
      { projects: [{ id: "p", name: "x", root: ROOT }], manualFolders: [] },
      { dirs: { claudeProjectsDir: join(base, "none"), codexSessionsDir: join(base, compressed ? "zst" : "plain") } },
    );
    expect(outcome.report.total.assistantMessages).toBe(1);
    expect(outcome.report.total.tokens).toMatchObject({ input: 100, output: 10 });
  });

  it("answers how many older parent conversations were read", async () => {
    const codex = join(base, "fork", "2026", "02", "01");
    mkdirSync(codex, { recursive: true });
    const childId = "cccccccc-0000-4000-8000-000000000003";
    const parent = join(codex, `rollout-2026-02-01T12-00-00-${ID}.jsonl`);
    writeFileSync(parent, text);
    utimesSync(parent, new Date("2026-02-01T12:00:00Z"), new Date("2026-02-01T12:00:00Z"));
    const child = text
      .replaceAll("2026-02-01", "2026-02-03")
      .replace(`"id":"${ID}"`, `"id":"${childId}","forked_from_id":"${ID}"`);
    writeFileSync(join(codex, `rollout-2026-02-03T12-00-00-${childId}.jsonl`), child);
    const outcome = await runUsageScan(
      { projects: [{ id: "p", name: "x", root: ROOT }], manualFolders: [], since: "2026-02-02T00:00:00Z" },
      { dirs: { claudeProjectsDir: join(base, "none"), codexSessionsDir: join(base, "fork") } },
    );
    const body = buildUsageResponse(outcome.report, {
      problems: outcome.problems,
      unattributedFiles: outcome.unattributedFiles,
      projectNames: ["x"],
      range: { since: "2026-02-02T00:00:00Z", until: null },
      durationMs: 1,
      locale: "en",
    });
    expect(body.cache).toEqual({ reused: 0, appended: 0, parsed: 1, parentProbes: 1 });
    expect(body.forkParents).toEqual({ unreadableFiles: 0, unverifiedForks: 0 });

    const parentText = readFileSync(parent, "utf8");
    const [head = "", ...rest] = parentText.split("\n");
    const second = zstdCompressSync(Buffer.from(rest.join("\n")));
    rmSync(parent);
    writeFileSync(`${parent}.zst`, Buffer.concat([zstdCompressSync(Buffer.from(`${head}\n`)), second.subarray(0, -8)]));
    utimesSync(`${parent}.zst`, new Date("2026-02-01T12:00:00Z"), new Date("2026-02-01T12:00:00Z"));
    const cut = await runUsageScan(
      { projects: [{ id: "p", name: "x", root: ROOT }], manualFolders: [], since: "2026-02-02T00:00:00Z" },
      { dirs: { claudeProjectsDir: join(base, "none"), codexSessionsDir: join(base, "fork") } },
    );
    expect(cut.report.unreadableParentFiles).toBe(1);
    expect(cut.report.codexForksUnverified).toBe(1);
  });

  it("reports a truncated archive as unreadable in the response, without hiding the other usage", async () => {
    const codex = join(base, "cut", "2026", "02", "01");
    mkdirSync(codex, { recursive: true });
    const name = `rollout-2026-02-01T12-00-00-${ID}.jsonl`;
    writeFileSync(join(codex, name), text);
    const other = "bbbbbbbb-0000-4000-8000-000000000002";
    const noise = Array.from({ length: 40_000 }, () =>
      JSON.stringify({ type: "noise", n: randomBytes(12).toString("hex") }),
    ).join("\n");
    const whole = zstdCompressSync(Buffer.from(text.replaceAll(ID, other) + noise));
    writeFileSync(join(codex, name.replace(ID, other) + ".zst"), whole.subarray(0, Math.floor(whole.length * 0.9)));
    const outcome = await runUsageScan(
      { projects: [{ id: "p", name: "x", root: ROOT }], manualFolders: [] },
      { dirs: { claudeProjectsDir: join(base, "none"), codexSessionsDir: join(base, "cut") } },
    );
    const body = buildUsageResponse(outcome.report, {
      problems: outcome.problems,
      unattributedFiles: outcome.unattributedFiles,
      projectNames: ["x"],
      range: { since: null, until: null },
      durationMs: 1,
      locale: "en",
    });
    expect(body.unreadableFiles).toBe(1);
    expect(body.tokens.input).toBeGreaterThanOrEqual(100);
    expect(body.forAgentText).toContain("unreadable compressed rollouts: 1");
  });

  it("answers only the number of damaged archives that no project can claim", async () => {
    const codex = join(base, "claim", "2026", "02", "01");
    mkdirSync(codex, { recursive: true });
    writeFileSync(join(codex, `rollout-2026-02-01T12-00-00-${ID}.jsonl`), text);
    const dirs = { claudeProjectsDir: join(base, "none"), codexSessionsDir: join(base, "claim") };
    const scan = async (since?: string) => {
      const outcome = await runUsageScan(
        { projects: [{ id: "p", name: "x", root: ROOT }], manualFolders: [], ...(since ? { since } : {}) },
        { dirs },
      );
      return buildUsageResponse(outcome.report, {
        problems: outcome.problems,
        unattributedFiles: outcome.unattributedFiles,
        projectNames: ["x"],
        range: { since: since ?? null, until: null },
        durationMs: 1,
        locale: "en",
      });
    };
    const clean = await scan();
    const bad = join(codex, "rollout-2026-02-01T12-00-00-bbbbbbbb-0000-4000-8000-000000000002.jsonl.zst");
    writeFileSync(bad, zstdCompressSync(Buffer.from(text)).subarray(0, 20));
    utimesSync(bad, new Date("2026-02-01T12:00:00Z"), new Date("2026-02-01T12:00:00Z"));
    const body = await scan();
    expect(clean.unattributedFiles).toBe(0);
    expect(body).toEqual({ ...clean, unattributedFiles: 1, forAgentText: body.forAgentText });
    expect(body.forAgentText).toContain("whose project cannot be told: 1");
    expect(JSON.stringify(body)).not.toContain("rollout-");
    expect(JSON.stringify(body)).not.toContain(base);
    expect((await scan("2026-02-01T11:00:00Z")).unattributedFiles).toBe(1);
    expect((await scan("2026-02-02T00:00:00Z")).unattributedFiles).toBe(0);
  });
});
