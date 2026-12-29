// Synthetic Sessions of January 2030 for the tests of a report of more Sessions than it lists (#659).
import { copyRows, type Fixture } from "./repro-fixture.js";

export const JANUARY = { language: "zh-TW", period: "month", date: "2030-01-15", timeZone: "UTC" } as const;

const STATUSES = ["passed", "gaps", "failed", "not_run", "not_supplied"] as const;
const VERIFICATION: Record<(typeof STATUSES)[number], string | null> = {
  passed: JSON.stringify({ status: "passed" }),
  gaps: JSON.stringify({ status: "passed", gaps: ["Not covered."] }),
  failed: JSON.stringify({ status: "failed", summary: "Broken." }),
  not_run: JSON.stringify({ status: "not_run" }),
  not_supplied: null,
};

/** The instant of the Session `index` of `total`: spread over the month, the last one the newest. */
export function spread(total: number): (index: number) => string {
  const step = Math.floor((30 * 86_400_000) / Math.max(total, 1));
  return (index) => new Date(Date.UTC(2030, 0, 2) + index * step).toISOString();
}

export interface PeriodSeed {
  readonly projects: readonly { id: string; root: string }[];
  /** Adds one more finished Session, as the seeded ones are, and returns its id. */
  add(index: number, completedAt: string, change?: Record<string, unknown>): string;
}

/**
 * `total` finished Sessions `s-<index>` over two projects, each with a note, and by its index a handoff, files, a
 * verification, an attachment and decisions. The oldest `beside` of them started before the month; besides them, as many
 * are in progress, finished after the month, and finished before it and changed in it.
 */
export function seedPeriod(
  f: Fixture,
  total: number,
  { beside = 0, completedAt = spread(total) }: { beside?: number; completedAt?: (index: number) => string } = {},
): PeriodSeed {
  const projects = [f.project("first"), f.project("second")];
  const copies = projects.map((project, index) => {
    f.finalize(project, `template-${index}`, { completedAt: "2029-06-01T00:00:00.000Z", files: [] });
    const row = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(project.id);
    return copyRows(f.db, "sessions", row as Record<string, unknown>);
  });
  const event = f.db.prepare(
    "INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?, ?, ?, ?, ?)",
  );
  const handoff = f.db.prepare(
    `INSERT INTO raw_snapshots (id, session_id, project_id, kind, content, captured_at) VALUES (?, ?, ?, 'handoff', 'Handoff.', ?)`,
  );
  const attachment = f.db.prepare(
    `INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at) VALUES (?, ?, ?, 'test', ?, ?)`,
  );
  const decision = f.db.prepare(
    `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insert = (id: string, index: number, change: Record<string, unknown>) => {
    const place = index % 5 === 0 ? 1 : 0;
    copies[place]!({ id, idempotency_key: id, title: `Session ${id}`, ...change });
    return projects[place]!.id;
  };
  const add = (index: number, at: string, change: Record<string, unknown> = {}) => {
    const id = `s-${index}`;
    const project = insert(id, index, {
      completed_at: at,
      created_at: at,
      updated_at: at,
      started_at: at,
      verification_json: VERIFICATION[STATUSES[(index * 7 + (index >> 3)) % 5]!],
      changed_files_json: JSON.stringify(Array.from({ length: index % 4 }, (_, file) => `src/${index}-${file}.ts`)),
      ...change,
    });
    event.run(`e-${index}`, id, "note", `Note ${index}.`, at);
    if (index % 4 === 0) event.run(`c-${index}`, id, "closing", `Closing ${index}.`, at);
    if (index % 3 === 0) handoff.run(`h-${index}`, id, project, at);
    if (index % 6 === 0) attachment.run(`a-${index}`, id, project, `run-${index}`, at);
    if (index % 5 === 0) decision.run(`dp-${index}`, id, project, 0, `Open ${index}`, "agent_autonomous", "pending");
    if (index % 7 === 0) decision.run(`dc-${index}`, id, project, 1, `Settled ${index}`, "user_requested", "confirmed");
    return id;
  };

  f.db.exec("BEGIN");
  for (let index = 0; index < total; index += 1)
    add(index, completedAt(index), index < beside ? { started_at: "2029-12-31T10:00:00.000Z" } : {});
  for (let index = 0; index < beside; index += 1) {
    const minutes = (day: string) => new Date(Date.parse(day) + index * 60_000).toISOString();
    const inside = minutes("2030-01-20T00:00:00.000Z");
    insert(`open-${index}`, index, {
      completed_at: inside,
      created_at: inside,
      updated_at: inside,
      started_at: inside,
      verification_json: JSON.stringify({ status: "in_progress" }),
    });
    const later = minutes("2030-02-01T03:00:00.000Z");
    insert(`later-${index}`, index, {
      completed_at: later,
      created_at: later,
      updated_at: later,
      started_at: "2030-01-31T10:00:00.000Z",
    });
    const before = minutes("2029-12-01T00:00:00.000Z");
    insert(`touched-${index}`, index, {
      completed_at: before,
      created_at: before,
      updated_at: inside,
      started_at: before,
    });
  }
  f.db.exec("COMMIT");
  return { projects, add };
}
