// The expected answers, worked out from stored facts alone: no read or judgement of the product is called, and the
// glob matcher is written here. Quadratic where that is the plainest statement.

/** `*` stays inside a segment, `**` crosses them, `?` is one character. */
export function globMatches(pattern, path) {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) =>
      part === "**/"
        ? "(?:.*/)?"
        : part === "**"
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part === "?"
              ? "[^/]"
              : part.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

const parsed = (json) => (json ? JSON.parse(json) : []);
export const touches = (appliesTo, files) =>
  files.some((file) => parsed(appliesTo).some((pattern) => globMatches(pattern, file)));

const tracked = (facts, projectId) => facts.projects.some((p) => p.id === projectId && p.status === "tracked");
const liveSession = (facts, id) => facts.sessions.some((s) => s.id === id && s.voided_at === null);

/** #612: every active Knowledge of the project whose appliesTo covers the path, whatever its rank. */
export function knowledgeForPath(facts, projectId, path) {
  return facts.knowledge
    .filter((k) => k.project_id === projectId && tracked(facts, projectId) && k.status === "active")
    .filter((k) => touches(k.applies_to_json, [path]))
    .map((k) => k.id);
}

/** #654: the pages of tracked projects that hold an unanswered update request. */
export function requestedPages(facts, projectId) {
  return facts.pages
    .filter((page) => (!projectId || page.project_id === projectId) && tracked(facts, page.project_id))
    .filter((page) => page.update_requested_at !== null)
    .map((page) => page.id);
}

/** #603: a report counts while it is not reversed and its Session, when it has one, is not voided. */
export function effectiveFeedback(facts, knowledgeId) {
  return facts.feedback.filter(
    (f) =>
      f.knowledge_id === knowledgeId &&
      f.reversed_at === null &&
      (f.session_id === null || liveSession(facts, f.session_id)),
  );
}

export function trustOf(facts, knowledgeId) {
  const item = facts.knowledge.find((k) => k.id === knowledgeId);
  const reports = effectiveFeedback(facts, knowledgeId);
  const latest = (kind) =>
    reports
      .filter((f) => (f.kind === "contradicted") === kind)
      .map((f) => f.occurred_at)
      .sort()
      .at(-1) ?? "";
  const confirmedAt = latest(false);
  const baseline = confirmedAt > item.created_at ? confirmedAt : item.created_at;
  const own = new Set([item.session_id, ...reports.filter((f) => f.kind !== "contradicted").map((f) => f.session_id)]);
  return {
    stale: facts.sessions.some(
      (s) =>
        s.project_id === item.project_id &&
        s.voided_at === null &&
        !own.has(s.id) &&
        s.completed_at > baseline &&
        touches(item.applies_to_json, parsed(s.changed_files_json)),
    ),
    confirmed: reports.filter((f) => f.kind !== "contradicted").length,
    contradicted: reports.filter((f) => f.kind === "contradicted").length,
    review: latest(true) > confirmedAt,
  };
}

/** #620: the cited Sessions of a page, and whether a Session shares a file with one or is linked to one. */
export function relatedToPage(facts, pageId, sessionId) {
  const page = facts.pages.find((p) => p.id === pageId);
  const cited = new Set(parsed(page.sections_json).flatMap((section) => section.sourceSessionIds ?? []));
  const filesOf = (id) => parsed(facts.sessions.find((s) => s.id === id)?.changed_files_json);
  const session = facts.sessions.find((s) => s.id === sessionId);
  if (!session || session.voided_at !== null) return false;
  const citedFiles = new Set([...cited].flatMap(filesOf));
  return (
    filesOf(sessionId).some((file) => citedFiles.has(file)) ||
    facts.links.some(
      (l) =>
        (l.session_id === sessionId && cited.has(l.related_session_id)) ||
        (l.related_session_id === sessionId && cited.has(l.session_id)),
    )
  );
}

/**
 * #725: the facts the "possibly stale" reminder of one Knowledge rests on. Nothing about the rest of the project is in
 * it: not the share of Sessions touching the pattern, not their number, not a revision.
 */
export function reminderBasis(facts, knowledgeId) {
  const item = facts.knowledge.find((k) => k.id === knowledgeId);
  return JSON.stringify([
    item.title,
    item.body,
    item.applies_to_json,
    item.status,
    item.review_json,
    facts.sessions
      .filter(
        (s) =>
          s.project_id === item.project_id &&
          s.voided_at === null &&
          s.completed_at > item.created_at &&
          touches(item.applies_to_json, parsed(s.changed_files_json)),
      )
      .map((s) => s.id)
      .sort(),
  ]);
}
