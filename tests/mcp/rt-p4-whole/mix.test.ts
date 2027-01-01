// P4_SEGMENTS and P4_FROM choose how many sequences and from which seed; each seed is one sequence. `--silent=false`
// shows what was done in them.
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { connect } from "../../helpers/mcp-write-entries.js";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { blank, cleanup, openPc, type Pc } from "../../storage/rt-p4-core/world.js";
import { Mix, type Wrong } from "./mix.js";

const SEGMENTS = Number(process.env.P4_SEGMENTS ?? 24);
const FROM = Number(process.env.P4_FROM ?? 1);
const STEPS = Number(process.env.P4_STEPS ?? 20);
/** Segments a pair of databases holds, each in a project of its own. */
const PER_PAIR = 12;

let now = 0;
beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

/** In memory an import makes no backup first, which is most of its time; a deletion needs a file to back up. */
function pairOf(onDisk: boolean): [Pc, Pc] {
  if (onDisk) return [blank("A"), blank("B")];
  const pair: [Pc, Pc] = [openPc("A", ":memory:", ""), openPc("B", ":memory:", "")];
  for (const { db } of pair) db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  return pair;
}

/** One line for each kind: how many there are, and the shortest. */
function told(wrongs: readonly Wrong[]): string[] {
  const byLength = [...wrongs].sort((left, right) => left.text.length - right.text.length);
  return [...new Set(wrongs.map(({ kind }) => kind))].map((kind) => {
    const ofKind = byLength.filter((wrong) => wrong.kind === kind);
    return `${kind} ×${ofKind.length}: ${ofKind[0]!.text}`;
  });
}

it("keeps what a person did, and says one thing everywhere, through every sequence", async () => {
  const wrongs: Wrong[] = [];
  const seen: Record<string, number> = {};
  let pcs: [Pc, Pc] | undefined;
  let clients: Client[] = [];
  let onDisk = true;
  for (let at = 0; at < SEGMENTS; at += 1) {
    if (at % PER_PAIR === 0) {
      for (const client of clients) await client.close();
      for (const { store } of pcs ?? []) store.close();
      onDisk = !onDisk;
      pcs = pairOf(onDisk);
      clients = await Promise.all(pcs.map(({ store }) => connect(store)));
    }
    const mix = new Mix(pcs!, FROM + at, (ms) => void vi.setSystemTime((now += ms)), onDisk);
    mix.run(STEPS);
    await mix.askAgents(clients);
    wrongs.push(...mix.wrongs);
    for (const [name, count] of Object.entries(mix.seen)) seen[name] = (seen[name] ?? 0) + count;
  }
  console.info(`${SEGMENTS} sequences from ${FROM}: ${JSON.stringify(seen)}`);
  expect(told(wrongs)).toEqual([]);
}, 3_000_000);
