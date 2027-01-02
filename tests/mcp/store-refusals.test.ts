// What the store refuses with words for the caller reaches REST with a status and MCP in the same words.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { entryComputer } from "../helpers/entry-computer.js";
import { send } from "../helpers/mcp-write-entries.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The one class the server turns into a status by its code, with every class below it. */
const CONVERTED = "RefusalError";
/** The errors no request meets as they are, and why. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  DatabaseSchemaChangedError: "isDatabaseSchemaChangedError: 503",
  LongWriteInProgressError: "databaseUnavailableReason: 503",
  DatabaseInitializationError: "the start of the program and the restore",
  DatabaseMaintenanceError: "the maintenance of the App and the command line",
  DatabaseRedactionError: "the command line",
  StoredTimesNeedReadingError: "the upgrade at the start",
  UnsupportedTextEncodingError: "the upgrade at the start",
  RestoreDatabaseError: "the restore",
  SnapshotTargetExistsError: "the backup, which takes another name",
  SnapshotTargetRefusedError: "the command line",
  KindReadError: "the reader of the attention list, which names the kind",
  SpoiledProjectionError: "the projector, which builds the projection again",
  KeptCountError: "the projector, which builds the projection again",
  ReadProbeUncountedError: "tests and benches",
  GitInsideWriteTransactionError: "a fault of the program: 500",
};

function textsBelow(folder: string): string {
  return readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join(ROOT, folder, file), "utf8"))
    .join("\n");
}

describe("every error class the store exports", () => {
  const store = textsBelow("packages/storage/src");
  const server = textsBelow("apps/server/src");
  const parents = new Map(
    [...store.matchAll(/^export (?:abstract )?class (\w+) extends (\w*Error)\b/gmu)].map(([, name, parent]) => [
      name!,
      parent!,
    ]),
  );
  const isConverted = (name: string | undefined): boolean =>
    name !== undefined && (name === CONVERTED || isConverted(parents.get(name)));

  it("has a status: by its code, in its route, or none because no request meets it", () => {
    expect(parents.size).toBeGreaterThan(20);
    const without = [...parents.keys()].filter(
      (name) => !isConverted(name) && !server.includes(`error instanceof ${name}`) && !(name in ELSEWHERE),
    );
    expect(without).toEqual([]);
  });

  it("is named as met elsewhere only while it stands", () => {
    expect(Object.keys(ELSEWHERE).filter((name) => !parents.has(name) || isConverted(name))).toEqual([]);
  });
});

it("a metadata backfill request that is not there is answered by REST as its other routes do", async () => {
  const c = await entryComputer();
  const sessionId = await c.finalize("kept");
  const body = { requestId: "none", updates: [{ sessionId, changedFiles: ["src/a.ts"] }] };
  const answer = await c.answer("POST", "/backfill/metadata", body);
  expect(answer).toEqual({ status: 200, body: { outcome: "not_found", requestId: "none" } });
  expect(answer).toEqual(await c.answer("POST", "/backfill/metadata-requests/none/cancel"));
  expect((await c.person("GET", `/sessions/${sessionId}`)).session.changedFiles).toEqual([]);
});

describe("a handoff folder or an excluded path the project cannot have", () => {
  const INSIDE = "must remain inside the tracked project root: ../x";
  const ITSELF = "must identify a path inside the tracked project root: .";
  it.each([
    [{ handoffDirectory: "../x" }, `Handoff directory ${INSIDE}`],
    [{ handoffDirectory: "." }, `Handoff directory ${ITSELF}`],
    [{ handoffDirectory: "a\u0000b" }, "Handoff directory must not contain U+0000."],
    [{ handoffDirectory: "notes.md" }, "Handoff directory must be a folder: notes.md"],
    [{ excludePaths: ["../x"] }, `Handoff path ${INSIDE}`],
    [{ excludePaths: ["."] }, `Handoff path ${ITSELF}`],
  ])("%j is refused with its reason by REST and MCP", async (fields, reason) => {
    const c = await entryComputer();
    writeFileSync(join(c.root, "notes.md"), "Synthetic.");
    const query = new URLSearchParams({ projectRoot: c.root });
    if ("handoffDirectory" in fields) query.set("handoffDirectory", fields.handoffDirectory!);
    else query.set("excludePath", fields.excludePaths[0]!);
    const input = { projectRoot: c.root, ...fields };
    const chosen = { ...input, sourcePaths: [".openspec/handoffs/a.md"] };
    const refused = { status: 400, body: { error: reason, code: "invalid_input" } };
    expect(await c.answer("GET", `/imports/handoffs/preview?${query}`)).toEqual(refused);
    expect(await c.answer("POST", "/imports/handoffs", chosen)).toEqual(refused);
    for (const [operation, sent] of [
      ["work_preview_handoff_import", input],
      ["work_import_handoffs", chosen],
    ] as const) {
      const { failed, body } = await send(c.client, operation, sent);
      expect([failed, body], operation).toEqual([true, reason]);
    }
  });
});
