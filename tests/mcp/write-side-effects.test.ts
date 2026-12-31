/*
 * What a write changes beside its request is registered, and told (tests/helpers/write-side-effects.ts):
 *
 *   changed(w) ⊆ asks ∪ always ∪ depends      always ⟹ the contract holds the sentence
 *   depends ⟹ done(state) ∧ told(state) ∧ ¬done(no state) ∧ ¬told(no state)
 */
import { afterAll, describe, expect, it } from "vitest";
import type { Answered as Receipt } from "../helpers/entry-computer.js";
import { callOf, connect, operationOf, REGISTERED_WRITES } from "../helpers/mcp-write-entries.js";
import {
  changesBetween,
  DEPENDS,
  ENTRIES,
  REGISTER,
  rowsOf,
  unitsOf,
  type Dependent,
} from "../helpers/write-side-effects.js";
import { WriteWorlds, type WriteEntry, type WriteWorld } from "../helpers/write-world.js";
import { NOTE_ITEM } from "../../apps/mcp/src/write-notes.js";

const worlds = new WriteWorlds();
afterAll(() => worlds.close());

/** Sends the entry's call and reads what it changed. */
async function measured(name: string, entry: WriteEntry) {
  const w = worlds.open(entry);
  const before = rowsOf(w.user.databaseHandle);
  const { failed, body } = await callOf(name)(w, entry);
  expect(failed, JSON.stringify(body)).toBe(false);
  return { w, receipt: body as Receipt, changed: changesBetween(before, rowsOf(w.user.databaseHandle)) };
}

const always = (operation: string) => Object.values(REGISTER[operation]!.always ?? {}).flatMap(unitsOf);
const registered = (operation: string) => [...unitsOf(REGISTER[operation]!.asks ?? {}), ...always(operation)];
const among = (name: string, names: Readonly<Record<string, unknown>>) =>
  Object.keys(names).filter((other) => operationOf(other) === name);

const seen = new Map<string, Set<string>>();
const note = (operation: string, changed: readonly string[]) =>
  seen.set(operation, new Set([...(seen.get(operation) ?? []), ...changed]));

describe("what a write changes beside its request", () => {
  it("is registered for every write of the server", () => {
    expect(Object.keys(REGISTER).sort()).toEqual(REGISTERED_WRITES);
    expect([...new Set(Object.keys(ENTRIES).map(operationOf))].sort()).toEqual(REGISTERED_WRITES);
  });

  it.each(Object.entries(ENTRIES))("is what is registered: %s", async (name, entry) => {
    const { changed } = await measured(name, entry);
    note(operationOf(name), changed);
    expect(changed).not.toEqual([]);
    expect(changed.filter((unit) => !registered(operationOf(name)).includes(unit))).toEqual([]);
  });

  it("is registered only where it happens", () => {
    const never = REGISTERED_WRITES.flatMap((operation) =>
      registered(operation).flatMap((unit) => (seen.get(operation)?.has(unit) ? [] : [`${operation}: ${unit}`])),
    );
    expect(never).toEqual([]);
  });

  it("is said by the contract where the request alone decides it", async () => {
    const client = await connect(worlds.open({ input: () => ({}) }).store);
    const missing: string[] = [];
    for (const operation of REGISTERED_WRITES) {
      const uri = `work-intelligence://agent/tool-contracts/${operation}`;
      const [content] = (await client.readResource({ uri })).contents as Array<{ text: string }>;
      for (const sentence of Object.keys(REGISTER[operation]!.always ?? {}))
        if (!content!.text.includes(sentence)) missing.push(`${operation}: ${sentence}`);
      // A contract that promises notes is held to one state in which there is one.
      if (content!.text.includes("`notes`") && among(operation, DEPENDS).length === 0)
        missing.push(`${operation}: notes`);
    }
    await client.close();
    expect(missing).toEqual([]);
  });
});

const inState = ({ entry, present }: Dependent): WriteEntry => ({
  ...entry,
  given: (w) => {
    const found = entry.given?.(w) ?? {};
    present({ ...w, found } as WriteWorld);
    return found;
  },
});

/** The text of a record from before authors were kept: tests/mcp/human-text-kept.test.ts. */
const UNTOLD = "text_replaced_unknown";
const codes = new Set<string>();

describe("what a write does because of what it finds", () => {
  it.each(Object.entries(DEPENDS))("is done and told, and else neither: %s", async (name, dependent) => {
    const { entry, done, told, changes = {} } = dependent;
    const state = await measured(name, inState(dependent));
    for (const { code } of state.receipt.notes?.items ?? []) codes.add(code);
    expect({ done: done(state.w), told: told(state.receipt) }, JSON.stringify(state.receipt)).toEqual({
      done: true,
      told: true,
    });
    const beside = state.changed.filter((unit) => !registered(operationOf(name)).includes(unit));
    expect(beside).toEqual(unitsOf(changes).sort());

    const plain = await measured(name, entry);
    expect({ done: done(plain.w), told: told(plain.receipt) }).toEqual({ done: false, told: false });
  });

  it("has a state here for every note a receipt can hold", () => {
    expect([...codes].sort()).toEqual(NOTE_ITEM.code.codes!.filter((code) => code !== UNTOLD).sort());
  });
});
