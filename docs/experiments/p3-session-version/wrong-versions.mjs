// Versions of the product that are wrong in one place, as edits of the compiled files, and the smallest model each has
// to fail: `[clocks, writes, depth]`.
const RECORDS = "session-record-service.js";
const RANK = "version-rank.js";
const TRANSFER = "project-data-transfer.js";

export const WRONG = {
  "the version is updated_at, as today": {
    edits: [[RANK, 'sessions: ["created_at", "content_updated_at", "voided_at"]', 'sessions: ["created_at", "updated_at", "voided_at"]']],
    run: ["clean", "title,link", 3],
  },
  "the version leaves the content time out": {
    edits: [[RANK, 'sessions: ["created_at", "content_updated_at", "voided_at"]', 'sessions: ["created_at", "voided_at"]']],
    run: ["clean", "title", 1],
  },
  "a link moves the content time": {
    edits: [[RECORDS, "this.touchSession(input.relatedSessionId, changedAt, { content: false })", "this.touchSession(input.relatedSessionId, changedAt, { content: true })"]],
    run: ["clean", "title,link", 3],
  },
  "evidence moves the content time": {
    edits: [["store.js", "this.sessionRecords.touchSession(evidence.sessionId, evidence.capturedAt, { content: false })", "this.sessionRecords.touchSession(evidence.sessionId, evidence.capturedAt, { content: true })"]],
    run: ["clean", "title,evidence", 3],
  },
  "a title does not move the content time": {
    edits: [[RECORDS, "this.touchSession(sessionId, updatedAt, { content: true });\n            this.db.prepare(\"UPDATE projects", "this.touchSession(sessionId, updatedAt, { content: false });\n            this.db.prepare(\"UPDATE projects"]],
    run: ["clean", "title", 1],
  },
  "a new decision list does not move the content time": {
    edits: [[RECORDS, "this.touchSession(sessionId, createdAt, { content: true })", "this.touchSession(sessionId, createdAt, { content: false })"]],
    run: ["clean", "decisions", 1],
  },
  "a void or restore does not move the content time": {
    edits: [[RECORDS, "this.touchSession(input.sessionId, occurredAt, { content: true })", "this.touchSession(input.sessionId, occurredAt, { content: false })"]],
    run: ["clean", "void", 3],
  },
  "metadata names its columns by hand and forgets where a file came from": {
    edits: [[RECORDS, 'column !== "content_updated_at" &&', '!["content_updated_at", "changed_files_provenance_json"].includes(column) &&']],
    run: ["clean", "sources", 1],
  },
  "the decision plan does not read the content time": {
    edits: [["project-data-decision-sets.js", '${versionColumns("sessions").join(", ")}', "created_at, updated_at, voided_at"]],
    run: ["clean", "decisions,review,link", 3],
  },
  "an empty content time is not read from updated_at": {
    edits: [[RANK, '{ content_updated_at: "updated_at" }', "{}"]],
    run: ["unstored", "title", 1],
  },
  "updated_at is still compared": {
    edits: [[RANK, '["redaction_count", "updated_at"]', '["redaction_count"]']],
    run: ["clean", "link", 1],
  },
  "an empty content time counts as another content": {
    edits: [[TRANSFER, 'column === "content_updated_at" && !(leftValue && rightValue)', "false"]],
    run: ["unstored", "title", 1],
  },
  "an update keeps this computer's content time": {
    edits: [[TRANSFER, '(LOCAL_DERIVED_FIELDS[table] ?? []).filter((field) => !(table === "sessions" && field === "updated_at"))', '[...(LOCAL_DERIVED_FIELDS[table] ?? []), ...(table === "sessions" ? ["content_updated_at"] : [])]']],
    run: ["clean", "title", 1],
  },
  "a link dates the content by the link before it": {
    edits: [[RECORDS, "content_updated_at = COALESCE(content_updated_at, updated_at), updated_at = ?", "content_updated_at = updated_at, updated_at = ?"]],
    run: ["clean", "title,link", 3],
  },
};
