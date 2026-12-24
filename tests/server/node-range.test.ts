import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SUPPORTED_NODE_RANGE } from "../../packages/shared/src/index.js";
import { DEFAULT_NODE_VERSION } from "../../scripts/desktop-runtime-spike/common.mjs";
import { SUPPORTED_NODE_RANGE as PLUGIN_NODE_RANGE } from "../../scripts/build-plugin.mjs";
import {
  exitUnlessSupportedNode,
  satisfiesNodeRange,
  UNSUPPORTED_NODE_EXIT_CODE,
  unsupportedNodeMessage,
} from "../../plugins/work-intelligence/scripts/node-range.mjs";

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const ENGINES_NODE = (JSON.parse(read("package.json")) as { engines: { node: string } }).engines.node;

// Written out by hand from the 2026-12 Node.js security releases, not derived from ENGINES_NODE or the evaluator:
// 24 line from 24.24.0 (12-09 release), 26 line from 26.15.1 (12-17 release, CVE-2026-143945); 22, 23 and 25 never.
const SUPPORTED = ["24.24.0", "v24.24.0", "24.24.1", "24.99.0", "26.15.1", "26.16.0", "v27.0.0", "30.1.2"];
const UNSUPPORTED = [
  "22.16.0",
  "22.23.5",
  "22.99.0",
  "23.11.0",
  "24.0.0",
  "24.22.3",
  "24.23.9",
  "25.0.0",
  "25.9.0",
  "26.0.0",
  "26.14.0",
  "26.15.0",
];

describe("the supported Node.js range", () => {
  it("is the union [24.24.0, 25) and [26.15.1, ∞), checked on a hand-written table", () => {
    expect(SUPPORTED.map((version) => satisfiesNodeRange(ENGINES_NODE, version))).toEqual(SUPPORTED.map(() => true));
    expect(UNSUPPORTED.map((version) => satisfiesNodeRange(ENGINES_NODE, version))).toEqual(
      UNSUPPORTED.map(() => false),
    );
  });

  it("is written once, in engines.node; the shared constant reads it and the plugin build copies it", () => {
    expect(SUPPORTED_NODE_RANGE).toBe(ENGINES_NODE);
    expect(PLUGIN_NODE_RANGE).toBe(ENGINES_NODE);
  });

  it("holds the Node.js the desktop App bundles", () => {
    expect(satisfiesNodeRange(ENGINES_NODE, DEFAULT_NODE_VERSION)).toBe(true);
  });

  it("is what every workflow pins: each node-version is the lower bound of one interval, and each bound is used", () => {
    const bounds = ENGINES_NODE.split("||").map((interval) => String(/>=(\d+\.\d+\.\d+)/.exec(interval)?.[1]));
    const used = new Set<string>();
    for (const file of readdirSync(new URL("../../.github/workflows", import.meta.url))) {
      const text = read(`.github/workflows/${file}`);
      const matches = [...text.matchAll(/node-version:\s*(\S+)/g)];
      // A line that does not match is not skipped silently: every setup-node step has exactly one node-version.
      expect(matches.length, `${file}: node-version lines`).toBe(text.split("actions/setup-node@").length - 1);
      for (const match of matches) {
        const pinned = String(match[1]);
        expect(bounds, `${file}: node-version ${pinned}`).toContain(pinned);
        used.add(pinned);
      }
    }
    expect([...used].sort()).toEqual([...bounds].sort());
  });
});

describe("satisfiesNodeRange", () => {
  it("orders a prerelease before the release with the same numbers, as semver does", () => {
    // A build between 26.15.0 and 26.15.1 reports 26.15.1-pre and does not hold the 26.15.1 fix.
    expect(satisfiesNodeRange(">=26.15.1", "26.15.1-pre")).toBe(false);
    expect(satisfiesNodeRange(ENGINES_NODE, "26.15.1-nightly20261210abcdef")).toBe(false);
    expect(satisfiesNodeRange(ENGINES_NODE, "24.24.0-rc.1")).toBe(false);
    expect(satisfiesNodeRange(ENGINES_NODE, "25.0.0-rc.1")).toBe(false);
    expect(satisfiesNodeRange(ENGINES_NODE, "24.24.1-rc.1")).toBe(true);
  });

  it("does not support a version it cannot read", () => {
    for (const version of ["", "garbage", "nightly", "24", "24.24", "v24.x.0"]) {
      expect(satisfiesNodeRange(ENGINES_NODE, version), version).toBe(false);
    }
  });

  it("reads partial bounds and refuses a range it cannot read instead of letting everything through", () => {
    expect(satisfiesNodeRange(">=24 <25", "24.0.0")).toBe(true);
    expect(satisfiesNodeRange(">=24 <25", "25.0.0")).toBe(false);
    expect(() => satisfiesNodeRange("^24.24.0", "24.24.0")).toThrow(/not >=X\.Y\.Z or <X\.Y\.Z/);
  });
});

describe("the refusal", () => {
  it("names the version found, the range and what to upgrade to; nothing when supported", () => {
    const message = unsupportedNodeMessage(ENGINES_NODE, "22.23.5", "zh-TW") ?? "";
    expect(message).toContain("22.23.5");
    expect(message).toContain(ENGINES_NODE);
    expect(message).toContain("24.24.0 以上、25 以前");
    expect(message).toContain("26.15.1 以上");
    expect(unsupportedNodeMessage(ENGINES_NODE, "24.24.0", "zh-TW")).toBeUndefined();
  });

  it("refuses every version when the range is missing, blank or unreadable, without throwing", () => {
    for (const range of [undefined, "", "  ", "^24.24.0"]) {
      const message = unsupportedNodeMessage(range, "24.24.0", "zh-TW") ?? "";
      expect(message, String(range)).toContain("讀不到這個安裝要求的 Node.js 範圍");
      expect(message, String(range)).toContain("24.24.0");
    }
  });

  it("ends an entry point with the refusal code and writes to stderr only when the version is out of range", () => {
    const calls: string[] = [];
    const options = {
      write: (text: string) => calls.push(`write:${text}`),
      exit: (code: number) => calls.push(`exit:${code}`),
    };
    exitUnlessSupportedNode(ENGINES_NODE, { ...options, version: "26.14.0" });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("26.14.0");
    expect(calls[1]).toBe(`exit:${UNSUPPORTED_NODE_EXIT_CODE}`);
    calls.length = 0;
    exitUnlessSupportedNode(ENGINES_NODE, { ...options, version: "26.15.1" });
    expect(calls).toEqual([]);
  });
});

describe("the gate sites use the one evaluator", () => {
  it.each([
    ["scripts/start.mjs", "gateScriptEntry("],
    ["apps/mcp/src/launcher.ts", "exitUnlessSupportedNode("],
    ["scripts/bootstrap-core.mjs", "unsupportedNodeMessage(dependencies.requiredNode"],
    ["scripts/standalone/work-intelligence.mjs", "gateScriptEntry("],
    ["scripts/dashboard.mjs", "unsupportedNodeMessage(range"],
    ["apps/server/src/doctor-core.ts", "unsupportedNodeMessage(SUPPORTED_NODE_RANGE"],
    ["apps/server/src/user-service.ts", "unsupportedNodeMessage(SUPPORTED_NODE_RANGE"],
  ])("%s evaluates the range with the one evaluator", (file, call) => {
    expect(read(file)).toContain(call);
  });

  it("nothing else keeps its own version comparison (every entry shell is covered by node-entry-shells.test.ts)", () => {
    for (const file of [
      "scripts/bootstrap-core.mjs",
      "scripts/service-runner.mjs",
      "scripts/start.mjs",
      "packages/shared/src/index.ts",
    ]) {
      expect(read(file), file).not.toMatch(/major\s*>=\s*\d+|isSupportedNode|MINIMUM_NODE/);
    }
  });

  it("scripts/standalone/node-range.mjs, which the standalone launcher imports, only re-exports the one evaluator", () => {
    const code = read("scripts/standalone/node-range.mjs")
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
      .trim();
    expect(code).toBe('export * from "../../plugins/work-intelligence/scripts/node-range.mjs";');
  });

  it("the builds copy engines.node beside each bundle, where its shells read it", () => {
    expect(read("scripts/build-plugin.mjs")).toMatch(/engines: \{ node: SUPPORTED_NODE_RANGE \}/);
    expect(read("scripts/build-standalone.mjs")).toMatch(/engines: \{ node: rootPackage\.engines\.node \}/);
  });

  it("the login service is not restarted after a refusal", () => {
    expect(read("apps/server/src/user-service.ts")).toContain("RestartPreventExitStatus=${UNSUPPORTED_NODE_EXIT_CODE}");
  });
});
