// Random histories of one evidence reference and one diagram key on two computers with skewed clocks. The truth is
// folded from the operations (which ops each copy has seen), never from the version columns.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { IMPORT_PATHS, type ImportPath } from "../helpers/import-paths.js";
import { closeMachines, machine, send, type Machine } from "../helpers/two-machine-evidence.js";

const HISTORIES = Number(process.env.WI_EVIDENCE_HISTORIES ?? 12);
const FIRST_SEED = Number(process.env.WI_EVIDENCE_SEED ?? 1);
const STEPS = 20;
const HOUR = 3_600_000;
const NOON = Date.UTC(2030, 0, 1, 12);
const TEXTS = ["passed", "failed", "flaky"];
const STRATEGIES: ProjectDataImportStrategy[] = ["newer-wins", "merge"];
const REQUEST_KEY = "history-diagram";

afterEach(() => vi.useRealTimers());

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  };
}

/** One copy of an item: what it says, which void it is under, and every write that led here. */
interface Copy {
  id: string;
  text: string;
  voidOp: number | undefined;
  voidedAt: string | undefined;
  seen: ReadonlySet<number>;
}

interface Side {
  m: Machine;
  skew: number;
  sessionId: string;
  evidence: Copy | undefined;
  diagram: Copy | undefined;
  corrections: Set<string>;
  /** Refused a correction for want of the original; then the original arrived from the other computer. */
  refusedMissing: boolean;
}

type Kind = "evidence" | "diagram";

/** A correction as a client would send it later: the void it read, and the text of that void. */
interface Read {
  at: string;
  voidOp: number;
  text: string;
}

const diagramSource = (text: string) => JSON.stringify({ version: 1, nodes: [{ id: "hive", label: text }] });

/** The diagram a computer's own calls mean: one the other attached on its own stands beside it, under its address. */
const DIAGRAM_HERE = `SELECT * FROM session_diagrams WHERE idempotency_key = '${REQUEST_KEY}'`;

function stored(side: Side, kind: Kind) {
  const detail = side.m.store.getSessionDetail(side.sessionId)!;
  if (kind === "evidence") {
    const row = detail.evidence[0];
    return row && { id: row.id, text: row.summary ?? "", voidedAt: row.voided?.at };
  }
  const here = side.m.db.prepare(DIAGRAM_HERE).get() as { id: string } | undefined;
  const row = detail.diagrams.find(({ id }) => id === here?.id);
  return (
    row && {
      id: row.id,
      text: (JSON.parse(row.source) as { nodes: [{ label: string }] }).nodes[0].label,
      voidedAt: row.voided?.at,
    }
  );
}

const correctionNotes = (side: Side) =>
  side.m.store
    .getSessionDetail(side.sessionId)!
    .events.filter((event) => event.details?.field === "evidence.summary")
    .map((event) => `${String(event.details!.previous)}>${String(event.details!.next)}`);

const rows = (side: Side) =>
  JSON.stringify(
    ["evidence", "session_diagrams", "void_audit", "work_events", "sessions", "projects"].map((table) =>
      side.m.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ),
  );

type Stored = Record<string, string | null>;

/** The times a local write moves, read before and after it. */
function times(side: Side, kind: Kind) {
  const all = (sql: string) => side.m.db.prepare(sql).all() as Stored[];
  return {
    item: all(kind === "evidence" ? "SELECT * FROM evidence" : DIAGRAM_HERE)[0],
    session: all("SELECT updated_at, content_updated_at FROM sessions")[0]!,
    project: all("SELECT updated_at FROM projects")[0]!.updated_at,
    audits: all("SELECT id, action, occurred_at FROM void_audit"),
    events: all("SELECT id, occurred_at FROM work_events"),
  };
}

/**
 * What a void, restore or correction wrote: the item, its audit record and its note carry the version's time, one past
 * the row's last; the work carries the clock's time, and its content did not change.
 */
function wrongTimes(
  before: ReturnType<typeof times>,
  after: ReturnType<typeof times>,
  kind: Kind,
  action: "voided" | "restored",
  corrected: boolean,
) {
  const now = new Date().toISOString();
  const previous = Math.max(
    ...["captured_at", "created_at", "voided_at", "state_changed_at"].map(
      (f) => Date.parse(before.item![f] ?? "") || 0,
    ),
  );
  const version = new Date(Math.max(Date.parse(now), previous + 1)).toISOString();
  const added = <T extends Stored>(list: T[], old: T[]) => list.filter((row) => !old.some((o) => o.id === row.id));
  const found = {
    item: after.item!.state_changed_at,
    updated: after.session.updated_at,
    content: after.session.content_updated_at,
    project: after.project,
    audits: added(after.audits, before.audits).map((row) => `${row.action}@${row.occurred_at}`),
    events: added(after.events, before.events).map((row) => row.occurred_at),
  };
  const expected: typeof found = {
    item: version,
    updated: now,
    content: before.session.content_updated_at ?? before.session.updated_at!,
    project: kind === "evidence" ? now : before.project,
    audits: kind === "evidence" ? [`${action}@${version}`] : [],
    events: corrected ? [version] : [],
  };
  return JSON.stringify(found) === JSON.stringify(expected)
    ? undefined
    : `${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`;
}

/**
 * `unheard` opens with voided evidence on A alone: B, which has only the Session, is sent the correction, then imports,
 * A voids again and B imports again, before the random steps.
 */
function history(seed: number, unheard: boolean) {
  const dice = random(seed);
  let clock = NOON;
  let op = 0;
  const trail: string[] = [];
  const counts = {
    corrected: 0,
    refusedStale: 0,
    imports: 0,
    taken: 0,
    sameTimeVoids: 0,
    blankRefused: 0,
    missingRefused: 0,
    revoidTaken: 0,
  };
  const fail = (message: string) =>
    new Error(`seed ${seed}${unheard ? " unheard" : ""}: ${message}\n  ${trail.join("\n  ")}`);
  const must = (condition: boolean, message: string) => {
    if (!condition) throw fail(message);
  };
  const skews = [dice.pick([-HOUR, 0, HOUR]), dice.pick([-HOUR, 0, HOUR])];
  const at = (skew: number) => vi.setSystemTime(clock + skew);

  at(0);
  const a = machine();
  const finalized = a.store.finalizeSession({
    projectRoot: a.root,
    idempotencyKey: "history",
    title: "History",
    summary: "Synthetic.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const b = machine(a.projectId);
  send(a, b, "bundle");
  const sides: Side[] = [a, b].map((m, i) => ({
    m,
    skew: skews[i]!,
    sessionId: finalized.session.id,
    evidence: undefined,
    diagram: undefined,
    corrections: new Set<string>(),
    refusedMissing: false,
  }));
  const reads: Read[] = [];

  /** The item as the product holds it is the truth's, and the answer said so. */
  const agrees = (side: Side, kind: Kind, label: string) => {
    const truth = side[kind];
    const row = stored(side, kind);
    must(
      JSON.stringify(row && [row.id, row.text, row.voidedAt ?? null]) ===
        JSON.stringify(truth && [truth.id, truth.text, truth.voidedAt ?? null]),
      `${label}: ${kind} is ${JSON.stringify(row)}, truth ${JSON.stringify(truth && { ...truth, seen: undefined })}`,
    );
  };

  const attach = (side: Side, kind: Kind, text: string) => {
    const truth = side[kind];
    const before = rows(side);
    const result =
      kind === "evidence"
        ? side.m.store.attachEvidence({ sessionId: side.sessionId, kind: "test", reference: "suite", summary: text })
        : side.m.store.attachDiagram({
            sessionId: side.sessionId,
            idempotencyKey: REQUEST_KEY,
            title: "Flow",
            kind: "architecture",
            formatVersion: 1,
            source: diagramSource(text),
          });
    const expected = !truth
      ? `${kind}_attached`
      : truth.voidOp !== undefined && (kind === "evidence" || truth.text === text)
        ? `${kind}_voided`
        : truth.text === text
          ? `${kind}_attached`
          : "idempotency_conflict";
    must(result.outcome === expected, `attach ${kind} ${text}: ${result.outcome}, expected ${expected}`);
    if (!truth) {
      side[kind] = { id: stored(side, kind)!.id, text, voidOp: undefined, voidedAt: undefined, seen: new Set([++op]) };
    } else {
      must(rows(side) === before, `attach ${kind} ${text} wrote over an existing item`);
    }
    if (result.outcome.endsWith("_attached")) {
      const row = stored(side, kind)!;
      must(row.text === text && !row.voidedAt, `${kind} answered attached but ${text} is not in effect`);
    }
  };

  const setVoid = (side: Side, kind: Kind, voided: boolean) => {
    const truth = side[kind];
    if (!truth || (truth.voidOp !== undefined) === voided) return;
    const change = { voided, ...(voided ? { reason: `Reason ${op + 1}.` } : {}) };
    const before = times(side, kind);
    if (kind === "evidence") side.m.store.setEvidenceVoid({ evidenceId: truth.id, ...change });
    else side.m.store.setDiagramVoid({ diagramId: truth.id, ...change });
    const wrong = wrongTimes(before, times(side, kind), kind, voided ? "voided" : "restored", false);
    must(!wrong, `${voided ? "void" : "restore"} ${kind} wrote ${wrong}`);
    const voidedAt = stored(side, kind)!.voidedAt;
    op += 1;
    if (voided && kind === "evidence") {
      if (reads.some((read) => read.at === voidedAt)) counts.sameTimeVoids += 1;
      reads.push({ at: voidedAt!, voidOp: op, text: truth.text });
    }
    side[kind] = { ...truth, voidOp: voided ? op : undefined, voidedAt, seen: new Set([...truth.seen, op]) };
  };

  const correct = (side: Side, read: Read, text: string | undefined) => {
    const truth = side.evidence;
    const before = rows(side);
    const request = {
      sessionId: side.sessionId,
      kind: "test",
      reference: "suite",
      summary: text,
      correctsVoidedAt: read.at,
    };
    // Nothing here to correct: the request is refused, not taken as a new attach.
    if (!truth) {
      const result = side.m.store.attachEvidence(request);
      must(result.outcome === "idempotency_conflict", `correct ${text} without the original: ${result.outcome}`);
      must(rows(side) === before, `correct ${text} without the original wrote`);
      counts.missingRefused += 1;
      side.refusedMissing = true;
      return;
    }
    const timesBefore = times(side, "evidence");
    // Two computers whose clocks are both behind can give two voids of one row the same time: the request names a time.
    // A request that sends no summary (left out or blank) corrects nothing.
    const sent = text?.trim() || undefined;
    const applies =
      truth.voidOp !== undefined && read.at === truth.voidedAt && sent !== undefined && sent !== truth.text;
    const result = side.m.store.attachEvidence(request);
    const expected = applies
      ? "evidence_attached"
      : truth.voidOp !== undefined
        ? "evidence_voided"
        : truth.text === sent
          ? "evidence_attached"
          : "idempotency_conflict";
    must(result.outcome === expected, `correct ${text}: ${result.outcome}, expected ${expected}`);
    if (applies) {
      const wrong = wrongTimes(timesBefore, times(side, "evidence"), "evidence", "restored", true);
      must(!wrong, `correct ${text} wrote ${wrong}`);
      counts.corrected += 1;
      side.corrections.add(`${truth.text}>${sent}`);
      side.evidence = {
        ...truth,
        text: sent,
        voidOp: undefined,
        voidedAt: undefined,
        seen: new Set([...truth.seen, ++op]),
      };
    } else {
      if (truth.voidOp !== undefined) counts.refusedStale += 1;
      if (truth.voidOp !== undefined && !sent && read.at === truth.voidedAt) counts.blankRefused += 1;
      must(rows(side) === before, `a refused or repeated correction ${text} wrote`);
    }
  };

  const carry = (from: Side, to: Side, path: ImportPath, strategy: ProjectDataImportStrategy) => {
    send(from.m, to.m, path, strategy);
    counts.imports += 1;
    for (const note of from.corrections) to.corrections.add(note);
    for (const kind of ["evidence", "diagram"] as const) {
      const file = from[kind];
      const mine = to[kind];
      if (!file) continue;
      if (!mine) {
        to[kind] = file;
        continue;
      }
      // Each computer attached its own before hearing of the other: its own calls still mean its own.
      if (mine.id !== file.id) continue;
      const fileHasAll = [...mine.seen].every((seen) => file.seen.has(seen));
      const mineHasAll = [...file.seen].every((seen) => mine.seen.has(seen));
      if (mineHasAll || strategy === "merge") continue;
      if (fileHasAll) {
        to[kind] = file;
        counts.taken += 1;
        if (kind === "evidence" && to.refusedMissing && file.voidOp !== undefined) counts.revoidTaken += 1;
        continue;
      }
      // Both wrote since they last agreed: either copy may win, whole.
      const row = stored(to, kind)!;
      if (row.text === file.text && (row.voidedAt ?? null) === (file.voidedAt ?? null)) to[kind] = file;
    }
  };

  // Most histories start from a row both computers hold: independent attaches make two rows that never merge.
  if (unheard) {
    const [first, second] = [sides[0]!, sides[1]!];
    const travel = () => {
      const path = dice.pick(IMPORT_PATHS);
      const strategy = dice.pick(STRATEGIES);
      trail.push(`A->B ${path} ${strategy}`);
      carry(first, second, path, strategy);
      agrees(second, "evidence", "opening import");
    };
    trail.push("A alone voids, B is sent the correction, then A voids again between two imports");
    at(first.skew);
    attach(first, "evidence", dice.pick(TEXTS));
    setVoid(first, "evidence", true);
    at(second.skew);
    correct(second, reads[0]!, dice.pick(TEXTS));
    travel();
    at(first.skew);
    setVoid(first, "evidence", false);
    setVoid(first, "evidence", true);
    travel();
  } else if (dice.below(4) > 0) {
    at(sides[0]!.skew);
    const text = dice.pick(TEXTS);
    attach(sides[0]!, "evidence", text);
    attach(sides[0]!, "diagram", text);
    carry(sides[0]!, sides[1]!, "bundle", "newer-wins");
    trail.push(`both hold ${text}`);
  }

  for (let step = 0; step < STEPS; step += 1) {
    clock += dice.pick([0, 1, 60_000, 2 * HOUR]);
    const i = dice.below(2);
    const side = sides[i]!;
    at(side.skew);
    const kind: Kind = dice.below(4) === 0 ? "diagram" : "evidence";
    const text = dice.pick(TEXTS);
    const action = dice.pick(["attach", "attach", "void", "void", "restore", "correct", "correct", "import", "import"]);
    let label = `${"AB"[i]} ${action} ${kind} ${text}`;
    if (action === "correct" && reads.length > 0) {
      // A computer without the row can only name a void it heard of from the other one.
      const heard = dice.below(3) === 0 || !side.evidence;
      const read = heard ? dice.pick(reads) : { at: side.evidence?.voidedAt, voidOp: 0, text: "" };
      const summary = dice.below(4) === 0 ? dice.pick([undefined, "", "   "]) : text;
      label = `${"AB"[i]} correct ${JSON.stringify(summary) ?? "without summary"} naming ${read.at ?? "nothing"}`;
      trail.push(label);
      if (read.at) correct(side, read as Read, summary);
    } else if (action === "import") {
      const path = dice.pick(IMPORT_PATHS);
      const strategy = dice.pick(STRATEGIES);
      label = `${"AB"[1 - i]}->${"AB"[i]} ${path} ${strategy}`;
      trail.push(label);
      carry(sides[1 - i]!, side, path, strategy);
    } else {
      trail.push(label);
      if (action === "attach") attach(side, kind, text);
      else if (action !== "correct") setVoid(side, kind, action === "void");
    }
    agrees(side, "evidence", label);
    agrees(side, "diagram", label);
    const notes = new Set(correctionNotes(side));
    must(
      notes.size === side.corrections.size && [...side.corrections].every((note) => notes.has(note)),
      `${label}: notes ${[...notes].join()} truth ${[...side.corrections].join()}`,
    );
  }
  return counts;
}

describe("random histories of voided items on two computers", () => {
  it(
    `${HISTORIES} histories from each start agree with the truth folded from their operations`,
    { timeout: 3_600_000 },
    () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const totals = {
        corrected: 0,
        refusedStale: 0,
        imports: 0,
        taken: 0,
        sameTimeVoids: 0,
        blankRefused: 0,
        missingRefused: 0,
        revoidTaken: 0,
      };
      for (let seed = FIRST_SEED; seed < FIRST_SEED + HISTORIES; seed += 1) {
        for (const unheard of [false, true]) {
          const counts = history(seed, unheard);
          for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += counts[key];
          closeMachines();
        }
      }
      console.info(`Evidence histories: ${JSON.stringify(totals)}`);
      expect(totals.corrected).toBeGreaterThan(0);
      expect(totals.taken).toBeGreaterThan(0);
      expect(totals.missingRefused).toBeGreaterThan(0);
      expect(totals.revoidTaken).toBeGreaterThan(0);
    },
  );
});
