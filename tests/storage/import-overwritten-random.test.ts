// Random histories of one record on two or three computers, each import checked against an oracle of its own: which values
// it must note, no other, and that a block a title shows no more is in no note of an import. Synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";
import { randomFrom } from "../helpers/random-text.js";

const [FIRST, LAST] = (process.env.OVERWRITTEN_SEEDS ?? "1-12").split("-").map(Number) as [number, number];
const WORDS = ["quokkaVault", "wombatLedger", "numbatCipher"];
const MARKER = "[REDACTED:private_block]";
const FIELDS = ["title", "completedAt", "startedAt", "git"] as const;

type Field = (typeof FIELDS)[number];
type Held = Record<Field, string | null>;
interface Note {
  id: string;
  field: Field;
  source: unknown;
  /** Every value it tells, the replaced one first, as `valueOf` spells them. */
  told: Array<string | null>;
}

const worlds: ExchangedRecord[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

const gitText = (git: unknown) => {
  const { commitSha, commit_sha, branch, git_branch } = (git ?? {}) as Record<string, unknown>;
  const said = [commitSha ?? commit_sha ?? null, branch ?? git_branch ?? null];
  return said.some((part) => part !== null) ? said.join("@") : null;
};

/** The four values of the record as its row holds them; a record in progress has no completion time. */
function valuesOf(on: Computer): Held {
  const row = on.db.prepare("SELECT * FROM sessions").get() as Record<string, string | null>;
  const goesOn = JSON.parse(row.verification_json!).status === "in_progress";
  return {
    title: row.title!,
    completedAt: goesOn ? null : row.completed_at!,
    startedAt: row.started_at!,
    git: gitText(row),
  };
}

function notesOf(on: Computer): Note[] {
  const rows = on.db.prepare("SELECT id, details_json, origin FROM work_events ORDER BY rowid").all();
  return rows.flatMap(({ id, details_json, origin }) => {
    const details = JSON.parse(String(details_json ?? "{}")) as Record<string, unknown>;
    if (origin === null || !("previous" in details) || !FIELDS.includes(details.field as Field)) return [];
    const field = details.field as Field;
    const told = [details.previous, details.next, details.claimed, details.observed].filter(
      (value) => value !== undefined,
    );
    return [
      {
        id: String(id),
        field,
        source: details.source,
        told: told.map((value) => (field === "git" ? gitText(value) : (value as string | null))),
      },
    ];
  });
}

/** The old title as a history may show it beside the new one. The titles made here hold whole blocks, apart. */
const hiddenBeside = (old: string, now: string) =>
  old.replaceAll(/<private>[^<]*<\/private>/g, (block) => (now.includes(block) ? block : MARKER));

/** What the import must have noted: the replaced values nothing else in the history tells. */
function owed(was: Held, is: Held, history: Note[]): string[] {
  return FIELDS.flatMap((field) => {
    if (was[field] === null) return [];
    const old = field === "title" ? hiddenBeside(was.title!, is.title!) : was[field];
    if (old === is[field] || history.some((note) => note.field === field && note.told.includes(old))) return [];
    return [`${field}: ${old}`];
  });
}

/** The rows that show the word though the title does not, but for the corrections of a title, which keep what they said. */
function leaks(made: ExchangedRecord, on: Computer, word: string): string[] {
  const tables = made.tablesHolding(on, word);
  const events = on.db.prepare("SELECT details_json FROM work_events WHERE instr(details_json, ?) > 0").all(word);
  const corrections = events.filter(({ details_json }) => {
    const { field, source } = JSON.parse(String(details_json)) as Record<string, unknown>;
    return field === "title" && source !== "import";
  });
  return tables.filter((table) => table !== "work_events" || corrections.length < events.length);
}

interface Counts {
  imports: number;
  notes: number;
  hides: number;
  shown: number;
}

function story(seed: number, counts: Counts): void {
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]) => from[random(from.length)]!;
  const made = new ExchangedRecord(["one", "two", "three"].slice(0, 2 + random(2)));
  worlds.push(made);
  const steps: string[] = [];
  const title = () => {
    const blocks = WORDS.filter(() => random(3) === 0).map((word) => `<private>${word}</private>`);
    return [`Work ${random(4)}`, ...blocks, `end ${random(2)}`].join(" ");
  };
  const git = () => (random(2) ? { commitSha: pick(["a1", "b2"]).repeat(20), branch: pick(["main", "side"]) } : {});

  const write = (on: Computer) => {
    const before = notesOf(on);
    const text = title();
    const hide = random(2) === 0;
    const goesOn = valuesOf(on).completedAt === null;
    const kind = goesOn ? pick(["finish", "start", "retitle"]) : pick(["retitle", "correct"]);
    steps.push(`${on.name} ${kind} ${text}${hide ? " hidden" : ""}`);
    if (kind === "correct") made.correct(on, { completedAt: made.time(random(3)), ...git() });
    else if (kind === "retitle") made.retitle(on, text, hide);
    else made.finish(on, { title: text, hide, inProgress: kind === "start", ...git() });
    // A write of this computer removes no history, whatever it hides in it.
    const left = new Set(notesOf(on).map(({ id }) => id));
    expect(
      before.filter(({ id }) => !left.has(id)),
      steps.join("\n"),
    ).toEqual([]);
    if (kind === "correct" || !hide) return;
    for (const word of WORDS.filter((each) => text.includes(each))) {
      counts.hides += 1;
      expect(leaks(made, on, word), `${word}\n${steps.join("\n")}`).toEqual([]);
    }
  };

  const take = (to: Computer, from: Computer) => {
    const path = pick(["bundle", "stream"] as const);
    const strategy = random(5) === 0 ? "merge" : "newer-wins";
    steps.push(`${to.name} takes ${from.name} (${path}, ${strategy})`);
    const was = valuesOf(to);
    const known = new Set([...notesOf(to), ...notesOf(from)].map(({ id }) => id));
    const kept = notesOf(to).map(({ id }) => id);
    const { changed } = made.take(to, from, path, strategy);
    const notes = notesOf(to);
    const added = notes.filter(({ id }) => !known.has(id));
    const history = notes.filter(({ id }) => known.has(id));
    expect(
      history.map(({ id }) => id),
      steps.join("\n"),
    ).toEqual(expect.arrayContaining(kept));
    expect(added.map(({ field, told }) => `${field}: ${told[0]}`).sort(), steps.join("\n")).toEqual(
      owed(was, valuesOf(to), history).sort(),
    );
    expect(added.every(({ source }) => source === "import")).toBe(true);
    counts.imports += 1;
    counts.notes += added.length;
    for (const word of changed ? WORDS : []) {
      if (valuesOf(to).title!.includes(word)) counts.shown += 1;
      else expect(leaks(made, to, word), `${word}\n${steps.join("\n")}`).toEqual([]);
    }
    return changed;
  };

  for (let step = 6 + random(7); step > 0; step -= 1) {
    const on = pick(made.computers);
    if (random(2)) write(on);
    else take(on, pick(made.computers.filter((other) => other !== on)));
  }
}

describe("random histories of a record on several computers", () => {
  it(
    `note what each import replaced and show no hidden block, seeds ${FIRST} to ${LAST}`,
    { timeout: 7_200_000 },
    () => {
      const counts: Counts = { imports: 0, notes: 0, hides: 0, shown: 0 };
      for (let seed = FIRST; seed <= LAST; seed += 1) {
        try {
          story(seed, counts);
        } catch (error) {
          throw new Error(`seed ${seed}`, { cause: error });
        }
        for (const world of worlds.splice(0)) world.close();
      }
      if (process.env.OVERWRITTEN_SEEDS) process.stderr.write(`${JSON.stringify(counts)}\n`);
      // The histories reach every case the oracle tells apart.
      for (const count of Object.values(counts)) expect(count).toBeGreaterThan(0);
    },
  );
});
