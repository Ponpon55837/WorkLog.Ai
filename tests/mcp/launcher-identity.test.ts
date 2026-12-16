// The launcher's identity is the SHA-256 of the file `pnpm build` emits for apps/mcp/src/launcher.ts: when it changes,
// every supervised MCP stops and asks its Agent to reconnect (supervision.ts). So "the hash changed" must be a decision
// somebody made: this table maps each MCP_LAUNCHER_VERSION to the hash of the file it identifies. Editing launcher.ts in
// any way that changes the emitted bytes (a comment included: tsconfig keeps comments) turns the current row red, and the
// way to green is to bump MCP_LAUNCHER_VERSION and add a row. The relation is the invariant: hash(launcher.js) = row[version].
// The comment above MCP_LAUNCHER_VERSION in launcher.ts says it is "bumped only when the launcher protocol with the child
// changes". That is older than this table and no longer the rule: the version is bumped whenever the emitted bytes change,
// the protocol or not. The sentence is a byte of launcher.ts (this card must not change one: RT6-M1), so it is left as it is
// and the next change to launcher.ts, for whatever reason, rewrites it in the same commit (RT7-L7).
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { MCP_LAUNCHER_VERSION } from "../../apps/mcp/src/launcher.js";

const LAUNCHER_HASH_BY_VERSION: Record<number, string> = {
  1: "007863e5dfd4d72cd21d5121e114249dc2706c485332e222a87a21da63e958d0",
};

const mcpDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/mcp");

/** What `tsc -p apps/mcp` writes to dist/launcher.js: the same options, this one file as the only root. */
function emittedLauncherHash(): string {
  const configPath = resolve(mcpDirectory, "tsconfig.json");
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(read.config, ts.sys, mcpDirectory).options;
  const launcher = resolve(mcpDirectory, "src/launcher.ts");
  // LF: .gitattributes keeps the source LF everywhere, and tsc would otherwise emit the platform's line ending.
  const program = ts.createProgram([launcher], {
    ...options,
    noEmit: false,
    declaration: false,
    declarationMap: false,
    newLine: ts.NewLineKind.LineFeed,
  });
  let emitted: string | undefined;
  program.emit(program.getSourceFile(launcher), (fileName, text) => {
    if (fileName.endsWith("launcher.js")) emitted = text;
  });
  if (emitted === undefined) throw new Error("tsc did not emit launcher.js");
  return createHash("sha256").update(emitted).digest("hex");
}

describe("the launcher identity is bound to MCP_LAUNCHER_VERSION", () => {
  it("emits the bytes recorded for the current version (changing them means bumping the version)", () => {
    expect(LAUNCHER_HASH_BY_VERSION[MCP_LAUNCHER_VERSION]).toBeDefined();
    expect(emittedLauncherHash()).toBe(LAUNCHER_HASH_BY_VERSION[MCP_LAUNCHER_VERSION]);
  });

  it("never records one hash under two versions, so a version names exactly one file", () => {
    const hashes = Object.values(LAUNCHER_HASH_BY_VERSION);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});
