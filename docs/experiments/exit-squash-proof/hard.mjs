// A schema-46 file made to be hard for a merged upgrade: a few instants in many spellings (so the order of the texts is
// not the order of the instants, and ties are common), ids whose order is not the order of the rows, JSON that is broken
// in every column a migration reads, and every kind of row 47 to 75 rewrites. All of it is drawn from one seed.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ROOT } from "./product.mjs";

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One instant in the spellings released versions accepted. */
export function spellings(ms) {
  const canonical = new Date(ms).toISOString();
  const shifted = (minutes) => {
    const sign = minutes < 0 ? "-" : "+";
    const size = Math.abs(minutes);
    const zone = `${sign}${String(Math.floor(size / 60)).padStart(2, "0")}:${String(size % 60).padStart(2, "0")}`;
    return new Date(ms + minutes * 60_000).toISOString().replace("Z", zone);
  };
  return [canonical, canonical, shifted(480), shifted(-300), ...(ms % 1000 === 0 ? [canonical.replace(".000Z", "Z")] : [])];
}

const BROKEN = ["", "{", "[1,", "nul", "{'a':1}", '{"lastConfirmedAt":'];

export function buildHard(path, seed, { sessions = 14 } = {}) {
  copyFileSync(join(ROOT, "tests", "fixtures", "upgrade", "schema-46.sqlite"), path);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  const random = mulberry32(seed);
  const below = (n) => Math.floor(random() * n);
  const pick = (list) => list[below(list.length)];
  const often = (share) => random() < share;
  const base = Date.UTC(2030, 4, 6, 7, 8, 9);
  const instants = [0, 1, 500, 1000, 60_000, 3_600_000, 5 * 3_600_000, 26 * 3_600_000].map((offset) => base + offset);
  const time = () => pick(spellings(pick(instants)));
  const maybe = (value, share = 0.5) => (often(share) ? value() : null);
  /** Unique, and in no order: neither the rows' nor the times'. */
  let made = 0;
  const id = (kind) => `${kind}-${String.fromCharCode(97 + below(26))}${String(below(1e6)).padStart(6, "0")}-${(made += 1)}`;
  const inserts = new Map();
  const insert = (table, row) => {
    const names = Object.keys(row);
    const key = `${table} ${names}`;
    if (!inserts.has(key))
      inserts.set(
        key,
        db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`),
      );
    inserts.get(key).run(...Object.values(row));
    return row;
  };
  db.exec("BEGIN");

  const projects = ["tracked", "tracked", "paused", "tracked"].map((status, index) =>
    insert("projects", {
      id: id("project"),
      name: `Hard ${index}`,
      root_path: `/synthetic/hard-${seed}-${index}`,
      status,
      created_at: time(),
      updated_at: time(),
      last_ingested_at: maybe(time),
    }),
  );

  const words = ["write the docs", "fix the test", "ship it", "  ", "write the docs", "\u3000"];
  const nextSteps = () => {
    const kind = below(6);
    if (kind === 0) return pick(BROKEN);
    if (kind === 1) return JSON.stringify({ nextSteps: "not a list" });
    if (kind === 2) return JSON.stringify({ nextSteps: [1, null, pick(words), { text: "x" }] });
    return JSON.stringify({ nextSteps: Array.from({ length: below(5) }, () => pick(words)), decisions: ["one"] });
  };
  const all = projects.flatMap((project) =>
    Array.from({ length: Math.ceil(sessions / projects.length) }, () => {
      const voided = often(0.2);
      return insert("sessions", {
        id: id("session"),
        project_id: project.id,
        idempotency_key: id("key"),
        title: "t",
        summary: "s",
        work_summary_json: nextSteps(),
        status: "finalized",
        completed_at: time(),
        created_at: time(),
        commit_sha: maybe(() => pick(["ABCDEF", "a".repeat(40)])),
        voided_at: voided ? time() : null,
        void_reason: voided ? "r" : null,
        started_at: maybe(time),
        updated_at: maybe(time),
        agent_client: maybe(() => pick(["codex", "cli"])),
        content_updated_at: maybe(time),
        receipt_revision: below(3),
      });
    }),
  );
  const of = (project) => all.filter((session) => session.project_id === project.id);

  for (const session of all) {
    for (let count = below(4); count > 0; count -= 1)
      insert("work_events", {
        id: id("event"),
        session_id: session.id,
        type: pick(["planning", "note", "finalized"]),
        summary: `event ${below(9)}`,
        details_json: pick([null, "{}", "{"]),
        occurred_at: time(),
      });
    for (let count = below(3); count > 0; count -= 1)
      insert("raw_snapshots", {
        id: id("snapshot"),
        session_id: session.id,
        project_id: session.project_id,
        kind: "handoff",
        content: `snapshot ${below(9)}`,
        captured_at: time(),
      });
    for (let count = below(3); count > 0; count -= 1)
      insert("evidence", {
        id: id("evidence"),
        session_id: session.id,
        project_id: session.project_id,
        kind: "file",
        reference: id("reference"),
        captured_at: time(),
        voided_at: maybe(time, 0.3),
      });
    if (often(0.4))
      insert("void_audit", {
        id: id("void"),
        target_type: "session",
        target_id: session.id,
        session_id: session.id,
        project_id: session.project_id,
        action: "voided",
        occurred_at: time(),
      });
    for (let position = 0; position < below(4); position += 1)
      insert("session_decisions", {
        id: id("decision"),
        session_id: session.id,
        project_id: session.project_id,
        position,
        text: "d",
        origin: pick(["user_requested", "agent_autonomous"]),
        review_status: pick(["pending", "confirmed", "rejected"]),
        reviewed_at: maybe(time),
      });
    // Rows the list does not hold, twice the same words, places that collide: what 73 has to place.
    for (let count = below(5); count > 0; count -= 1) {
      const item = insert("outstanding_items", {
        id: id("item"),
        source_session_id: session.id,
        project_id: session.project_id,
        position: pick([0, 0, 1, 2, 7, 2_000_000]),
        text: pick(words),
        status: pick(["pending", "completed", "not_needed"]),
        created_at: time(),
        updated_at: time(),
      });
      insert("outstanding_item_events", {
        id: id("change"),
        item_id: item.id,
        project_id: item.project_id,
        to_status: "pending",
        source: pick(["agent", "web"]),
        created_at: time(),
      });
    }
  }
  const linked = new Set();
  for (let count = 0; count < all.length; count += 1) {
    const [from, to] = [pick(all), pick(all)];
    if (from === to || linked.has(from.id + to.id)) continue;
    linked.add(from.id + to.id);
    insert("session_links", {
      id: id("link"),
      session_id: from.id,
      related_session_id: to.id,
      relation: pick(["continues", "related"]),
      source: pick(["web", "agent"]),
      created_at: time(),
    });
  }

  const knowledge = [];
  for (const project of projects)
    for (let count = 0; count < 6; count += 1) {
      const cites = pick([null, pick(of(project)).id, pick(of(project)).id, pick(all).id, "session-that-is-gone"]);
      const confirms = pick([null, null, pick(of(project)).id, pick(all).id]);
      // Mostly an earlier item of the project, sometimes another project's, itself, or one that comes later (a cycle).
      const own = knowledge.filter((item) => item.project_id === project.id);
      const row = {
        id: id("knowledge"),
        project_id: project.id,
        session_id: cites,
        idempotency_key: id("key"),
        kind: "pattern",
        title: "k",
        body: "b",
        status: pick(["active", "active", "archived"]),
        created_at: time(),
        updated_at: time(),
        last_confirmed_at: confirms ? time() : maybe(time),
        last_confirmed_session_id: confirms,
        supersedes_id: own.length > 0 && often(0.6) ? pick(own).id : often(0.1) && knowledge.length ? pick(knowledge).id : null,
        convention_confirmed_at: pick([null, null, "", time()]),
      };
      if (often(0.05)) row.supersedes_id = row.id;
      knowledge.push(insert("knowledge", row));
    }
  if (often(0.6)) {
    const own = knowledge.filter((item) => item.project_id === projects[0].id);
    const turn = db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?");
    turn.run(own[2].id, own[0].id);
    turn.run(own[0].id, own[1].id);
    turn.run(own[1].id, own[2].id);
  }

  for (const item of knowledge) {
    for (let count = below(4); count > 0; count -= 1)
      insert("knowledge_audit", {
        id: id("audit"),
        knowledge_id: item.id,
        project_id: item.project_id,
        action: "updated",
        before_json: pick([null, "{}", ...BROKEN]),
        after_json: pick(["{}", ...BROKEN]),
        changed_fields_json: pick(["[]", '["lastConfirmedAt"]', ...BROKEN]),
        occurred_at: time(),
      });
    // A manual confirmation, sometimes withdrawn later, sometimes with its feedback row still there.
    if (often(0.6)) {
      const at = time();
      const confirmation = insert("knowledge_audit", {
        id: id("audit"),
        knowledge_id: item.id,
        project_id: item.project_id,
        action: "updated",
        before_json: pick([null, "{}", "{", JSON.stringify({ lastConfirmedAt: time() })]),
        after_json: JSON.stringify({ lastConfirmedAt: at }),
        changed_fields_json: pick(['["lastConfirmedAt"]', '["lastConfirmedAt"]', '["lastConfirmedAt"]', "["]),
        occurred_at: at,
      });
      for (let count = below(3); count > 0; count -= 1)
        insert("knowledge_audit", {
          id: id("audit"),
          knowledge_id: item.id,
          project_id: item.project_id,
          action: "updated",
          before_json: pick([JSON.stringify({ lastConfirmedAt: at }), "{"]),
          after_json: pick(["{}", JSON.stringify({ lastConfirmedAt: time() }), "{"]),
          changed_fields_json: '["lastConfirmedAt"]',
          occurred_at: time(),
        });
      if (often(0.3))
        insert("knowledge_feedback", {
          id: confirmation.id,
          knowledge_id: item.id,
          project_id: item.project_id,
          kind: "manual_confirm",
          occurred_at: at,
        });
    }
    for (const session of of({ id: item.project_id }).slice(0, below(3)))
      insert("knowledge_feedback", {
        id: id("feedback"),
        knowledge_id: item.id,
        project_id: item.project_id,
        session_id: session.id,
        kind: pick(["applied", "contradicted"]),
        occurred_at: time(),
      });
  }

  for (const project of projects) {
    const own = of(project);
    const candidates = [];
    for (let count = 0; count < 4; count += 1) {
      const request = insert("knowledge_candidate_requests", {
        id: id("candidates"),
        project_id: project.id,
        status: pick(["pending", "processing", "completed", "failed", "cancelled"]),
        requested_at: time(),
        started_at: maybe(time),
        completed_at: maybe(time),
        failure_reason: maybe(() => "f"),
      });
      for (let results = below(3); results > 0; results -= 1)
        candidates.push(
          insert("knowledge_candidates", {
            id: id("candidate"),
            request_id: request.id,
            project_id: project.id,
            session_id: pick(own).id,
            kind: "gotcha",
            title: "c",
            body: "b",
            rationale: "r",
            status: pick(["proposed", "accepted", "rejected"]),
            created_at: time(),
            decided_at: maybe(time),
            reviewed_by: pick([null, "user", "agent"]),
          }),
        );
    }
    let open = false;
    for (let count = 0; count < 3; count += 1) {
      const status = open ? pick(["completed", "cancelled"]) : pick(["pending", "processing", "failed", "completed"]);
      open ||= ["pending", "processing", "failed"].includes(status);
      const request = insert("agent_review_requests", {
        id: id("review"),
        project_id: project.id,
        idempotency_key: id("key"),
        status,
        requested_at: time(),
        item_count: 3,
      });
      const decided = often(0.5);
      const decisions = db.prepare("SELECT id FROM session_decisions WHERE project_id = ?").all(project.id);
      const reviewed = new Set();
      for (let position = 0; position < below(5); position += 1) {
        const kind = pick(["decision", "candidate", "knowledge"]);
        const from = { decision: decisions, candidate: candidates, knowledge: knowledge.filter((k) => k.project_id === project.id) }[kind];
        if (from.length === 0) continue;
        const item = pick(from).id;
        if (reviewed.has(kind + item)) continue;
        reviewed.add(kind + item);
        const verdict = decided || often(0.4);
        insert("agent_review_request_items", {
          id: id("reviewed"),
          request_id: request.id,
          project_id: project.id,
          item_kind: kind,
          item_id: item,
          position,
          fingerprint: "stale",
          outcome: verdict ? pick(["applied", "skipped_stale"]) : null,
          decided_at: verdict ? time() : null,
          overturned_at: verdict ? maybe(time, 0.4) : null,
        });
      }
    }
    for (let count = 0; count < 3; count += 1) {
      const request = insert("outstanding_cleanup_requests", {
        id: id("cleanup"),
        project_id: project.id,
        idempotency_key: id("key"),
        status: count === 0 ? pick(["pending", "awaiting_review"]) : pick(["completed", "cancelled"]),
        requested_at: time(),
        item_count: 1,
      });
      const submission = insert("outstanding_cleanup_submissions", {
        id: id("submission"),
        request_id: request.id,
        project_id: project.id,
        idempotency_key: id("key"),
        payload_hash: "h",
        created_at: time(),
      });
      const examined = often(0.5);
      db.prepare("SELECT id, source_session_id FROM outstanding_items WHERE project_id = ? ORDER BY id LIMIT ?")
        .all(project.id, below(3))
        .forEach((item, position) =>
          insert("outstanding_cleanup_request_items", {
            id: id("held"),
            request_id: request.id,
            project_id: project.id,
            item_id: item.id,
            source_session_id: item.source_session_id,
            position,
            text: "x",
            item_updated_at: time(),
            source_updated_at: time(),
            source_fingerprint: "stale",
            source_completed_at: time(),
            examined_submission_id: examined || often(0.3) ? submission.id : null,
          }),
        );
    }
    for (const slug of ["one", "two", "three"]) {
      const checked = pick([null, pick(own).id, pick(own).id, pick(all).id]);
      const page = insert("knowledge_pages", {
        id: id("page"),
        project_id: project.id,
        slug,
        title: "p",
        question: "q",
        sections_json: pick([
          "[]",
          "[",
          // Valid JSON that is no list, or a list holding a number, stops the product's own upgrade when a page of the project is hidden (README).
          project.status === "paused" ? pick(['{"sourcedThrough":"x"}', "[3]"]) : "nul",
          JSON.stringify([{ heading: "h", sourcedThrough: time() }, { sourcedThrough: null }]),
        ]),
        version: below(3),
        sourced_through: maybe(time),
        created_at: time(),
        updated_at: time(),
        checked_through_session_id: checked,
        covered_through_completed_at: pick([null, "", time()]),
        covered_through_session_id: pick([null, checked, pick(own).id]),
      });
      for (let version = 1; version <= below(4); version += 1)
        insert("knowledge_page_versions", {
          id: id("version"),
          page_id: page.id,
          project_id: project.id,
          version,
          title: "p",
          question: "q",
          sections_json: pick(["[]", "["]),
          author: "agent",
          created_at: time(),
        });
    }
    for (const kind of ["knowledge", "knowledge_page", "decision", "synthesis"])
      insert("attention_preferences", {
        id: id("preference"),
        project_id: project.id,
        kind,
        source_id: kind === "knowledge" ? knowledge.find((k) => k.project_id === project.id).id : id("source"),
        source_revision: "stale",
        state: "hidden",
        revision: 1,
        updated_at: time(),
      });
  }

  // Report versions in few groups, so a group has several, with none, one or two of them flagged current.
  for (let count = 0; count < 10; count += 1) {
    const project = pick([null, projects[0].id, projects[1].id]);
    const range = { project_id: project, period: "day", range_from: pick(["2030-05-06", "2030-05-07"]), range_to: "2030-05-07" };
    const request = insert("report_synthesis_requests", {
      id: id("report"),
      idempotency_key: id("key"),
      scope_type: project ? "project" : "all",
      ...range,
      status: pick(["pending", "processing", "completed", "failed", "cancelled"]),
      requested_at: time(),
      failure_reason: maybe(() => "f"),
    });
    for (let versions = below(3); versions > 0; versions -= 1)
      insert("report_summaries", {
        id: id("summary"),
        request_id: request.id,
        ...range,
        title: "r",
        executive_summary: "e",
        generated_by_agent: "a",
        prompt_version: "1",
        created_at: time(),
        is_current: often(0.3) ? 1 : 0,
      });
    insert("metadata_backfill_requests", {
      id: id("backfill"),
      idempotency_key: id("key"),
      scope_type: project ? "project" : "all",
      project_id: project,
      status: pick(["pending", "processing", "completed"]),
      requested_at: time(),
      completed_at: maybe(time),
    });
  }
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}
