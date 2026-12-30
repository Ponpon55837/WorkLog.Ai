import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { KNOWLEDGE_CONVENTION_LIMIT } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough } from "./import-paths.js";

const STEPS = 14;
const RULES = 8;

/** What a person did on one computer with one rule, written down apart from the product. */
interface Truth {
  /** The person's last word here; a mark that only came with a file is none. */
  word: "on" | "off" | undefined;
  /** Whether the rule ever had a mark here. */
  had: boolean;
  /** The time of the mark it has here. */
  mark: string | undefined;
  text: string;
  active: boolean;
  /** Changes of the rule itself this copy knows. One computer makes them all, so the larger number is the newer copy. */
  changes: number;
}

interface Computer {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
}

const directory = mkdtempSync(join(tmpdir(), "wi-conventions-random-"));
const computers: Computer[] = [0, 1, 2].map(() => {
  const store = new WorkIntelligenceStore(":memory:");
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => vi.useRealTimers());

afterAll(() => {
  for (const { store } of computers) store.close();
  rmSync(directory, { recursive: true, force: true });
});

function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

const marksOf = (truth: ReadonlyMap<string, Truth>) => [...truth].filter(([, { mark }]) => mark !== undefined);

/** What an import must leave, from what was written down of the two computers alone. `merge` takes no newer copy. */
function imported(here: ReadonlyMap<string, Truth>, file: ReadonlyMap<string, Truth>, takesNewer: boolean) {
  const after = new Map<string, Truth>();
  for (const [id, sent] of file) {
    const mine = here.get(id);
    const source = !mine || (takesNewer && sent.changes > mine.changes) ? sent : mine;
    const keeps = mine?.mark !== undefined && source.active && (source.text === mine.text || sent.mark !== undefined);
    after.set(id, {
      ...{ text: source.text, active: source.active, changes: source.changes },
      ...{ word: mine?.word, had: mine?.had ?? false, mark: keeps ? mine.mark : undefined },
    });
  }
  for (const [id, mine] of here) if (!after.has(id)) after.set(id, mine);
  const open = [...file].flatMap(([id, sent]) => {
    const next = after.get(id)!;
    return sent.mark !== undefined && !next.had && next.active && next.text === sent.text
      ? [{ id, at: sent.mark }]
      : [];
  });
  open.sort((left, right) => (left.at + left.id < right.at + right.id ? -1 : 1));
  const brought = open.slice(0, KNOWLEDGE_CONVENTION_LIMIT - marksOf(after).length);
  for (const { id, at } of brought) Object.assign(after.get(id)!, { mark: at, had: true });
  const differ = [...file].filter(([id, sent]) => {
    if (!here.has(id)) return false;
    const { mark } = after.get(id)!;
    if (sent.mark !== undefined) return mark === undefined && here.get(id)!.mark === undefined;
    return sent.word === "off" && mark !== undefined;
  });
  return { after, brought: brought.length, differ: differ.length };
}

/** One of the parts the sequences are run in, each in a file of its own so that they run beside each other. */
export function testRandomConventions(first: number, count: number): void {
  it(`keeps what people said of the marks through ${count} random sequences on three computers`, () => {
    const seen = { imports: 0, brought: 0, differ: 0, full: 0 };
    for (let sequence = first; sequence < first + count; sequence += 1) {
      const next = numbers(sequence + 1);
      const projectRoot = join(directory, `yard-${sequence}`);
      mkdirSync(projectRoot);
      const projectId = computers[0]!.store.addProject(`Yard ${sequence}`, projectRoot).id;
      computers[0]!.store.updateProject(projectId, { status: "tracked" });
      const truths = computers.map(() => new Map<string, Truth>());
      const tick = () => vi.setSystemTime(Date.now() + 1_000);

      const stored = (at: number) =>
        computers[at]!.db.prepare("SELECT * FROM knowledge WHERE project_id = ? ORDER BY id").all(projectId) as Array<
          Record<string, string | null>
        >;
      const check = (at: number, step: string) =>
        expect(
          stored(at).map(({ id, convention_confirmed_at: mark, body, status }) => [id, mark, body, status]),
          `sequence ${sequence}, ${step}`,
        ).toEqual(
          [...truths[at]!]
            .sort(([left], [right]) => (left < right ? -1 : 1))
            .map(([id, { mark, text, active }]) => [id, mark ?? null, text, active ? "active" : "archived"]),
        );

      const record = () => {
        const number = truths[0]!.size;
        const text = `Body ${number}, version 0.`;
        const result = computers[0]!.store.recordKnowledge(
          {
            ...{ projectRoot, idempotencyKey: `yard-${sequence}-${number}`, kind: "pattern" },
            ...{ title: `Yard ${sequence} rule ${number}`, body: text },
          },
          "agent",
        );
        if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
        const truth = { word: undefined, had: false, mark: undefined, text, active: true, changes: 1 };
        truths[0]!.set(result.knowledge.id, truth);
        return result.knowledge.id;
      };
      const setMark = (at: number, knowledgeId: string, confirmed: boolean) => {
        const result = computers[at]!.store.setKnowledgeConvention({ projectRoot, knowledgeId, confirmed });
        const truth = truths[at]!.get(knowledgeId)!;
        if (result.outcome !== "knowledge_updated") {
          expect(confirmed && (!truth.active || marksOf(truths[at]!).length === KNOWLEDGE_CONVENTION_LIMIT)).toBe(true);
          return;
        }
        if (confirmed === (truth.mark !== undefined)) return;
        truth.word = confirmed ? "on" : "off";
        truth.had = true;
        truth.mark = confirmed ? new Date().toISOString() : undefined;
      };
      /**
       * The first computer alone changes the rules themselves, so no import has a question. A person who edits a text
       * keeps its mark, and archiving a rule takes it.
       */
      const change = (knowledgeId: string) => {
        const truth = truths[0]!.get(knowledgeId)!;
        const { store } = computers[0]!;
        if (next(3) > 0 && truth.active) {
          truth.text = `${truth.text.split(",")[0]}, version ${truth.changes}.`;
          const edited = store.updateKnowledge({ projectRoot, knowledgeId, body: truth.text }, "user");
          expect(edited.outcome, JSON.stringify(edited)).toBe("knowledge_updated");
        } else {
          truth.active = !truth.active;
          store.updateKnowledge({ projectRoot, knowledgeId, status: truth.active ? "active" : "archived" }, "user");
          truth.mark = undefined;
        }
        truth.changes += 1;
      };
      const carry = (from: number, to: number) => {
        const bundle = computers[from]!.store.exportProjectData({ projectIds: [projectId] });
        const path = IMPORT_PATHS[sequence % IMPORT_PATHS.length]!;
        const strategy = next(3) === 0 ? "merge" : "newer-wins";
        const input = () => importInputThrough(path, bundle, { strategy });
        const wanted = imported(truths[to]!, truths[from]!, strategy === "newer-wins");
        const { store } = computers[to]!;
        const first = input();
        const preview = store.previewProjectDataImport(first);
        const result = store.importProjectData(first);
        for (const answer of [preview, result]) {
          expect([answer.conventionsBrought ?? 0, answer.conventionsKeptLocal ?? 0]).toEqual([
            wanted.brought,
            wanted.differ,
          ]);
        }
        truths[to] = wanted.after;
        store.updateProject(projectId, { status: "tracked" });
        check(to, `import from ${from} to ${to}`);
        const before = stored(to);
        expect(store.importProjectData(input()).changed).toBe(false);
        expect(stored(to)).toEqual(before);
        seen.imports += 1;
        seen.brought += wanted.brought;
        seen.differ += wanted.differ;
        if (marksOf(wanted.after).length === KNOWLEDGE_CONVENTION_LIMIT) seen.full += 1;
      };

      for (let rule = 0; rule < RULES - 2; rule += 1) record();
      carry(0, 1);
      carry(0, 2);
      // Marks set before the computers hear of each other: enough for the limit to matter.
      for (let mark = 0; mark < RULES; mark += 1) {
        tick();
        setMark(next(3), [...truths[0]!.keys()][next(truths[0]!.size)]!, true);
      }
      for (let step = 0; step < STEPS; step += 1) {
        tick();
        const at = next(3);
        const ids = [...truths[at]!.keys()];
        const id = ids[next(ids.length)]!;
        const act = next(16);
        if (act < 5) setMark(at, id, true);
        else if (act < 8) setMark(at, id, false);
        else if (act < 9) change([...truths[0]!.keys()][next(truths[0]!.size)]!);
        else if (act < 10 && truths[0]!.size < RULES) setMark(0, record(), true);
        else carry(at, (at + 1 + next(2)) % 3);
      }
      for (const at of [0, 1, 2]) check(at, "the end");
    }
    expect(Math.min(seen.brought, seen.differ, seen.full)).toBeGreaterThan(count / 4);
  }, 300_000);
}
