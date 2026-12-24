/*
 * What the two tables and the skips should hold, from the `sessions` rows alone. Plain loops over whole lists, its own
 * path functions, hash and JSON reading; nothing is shared with `projection.mjs`.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { parseInstant } from "../../../packages/core/dist/instant.js";

/** Segment by segment instead of by replacement; undefined for what is no path. */
export function exactOf(raw) {
  const text = raw.replace(/\p{Surrogate}/gu, "\ufffd");
  const parts = text.split(/[/\\]+/);
  const absolute = parts.length > 1 && parts[0] === "";
  if (absolute) parts.shift();
  if (parts.at(-1) === "") parts.pop();
  // A leading "." is a prefix only when a separator follows it: "./a" and "./", but not ".".
  const separated = /[/\\]$/.test(text);
  while (!absolute && parts[0] === "." && (parts.length > 1 || separated)) parts.shift();
  const path = (absolute ? "/" : "") + parts.join("/");
  return path === "" || path === "/" || path.includes("\u0000") ? undefined : path;
}

export const keyOf = (exact) => exact.normalize("NFC").toLowerCase().normalize("NFC");

export function hashOf(projectId, text, bits = 48) {
  const digest = createHash("sha256")
    .update(Buffer.concat([Buffer.from(projectId), Buffer.from([0]), Buffer.from(text)]))
    .digest();
  let value = 0n;
  for (let at = 0; at < 6; at += 1) value = value * 256n + BigInt(digest[at]);
  return Number(value % (1n << BigInt(bits)));
}

const list = (text, note) => {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    note("invalid_json");
    return [];
  }
  if (Array.isArray(value)) return value;
  note(value === null ? "json_null" : "invalid_json");
  return [];
};

function sessionTruth(session, { K, bits }) {
  const skips = [];
  const note = (reason) => {
    if (!skips.includes(reason)) skips.push(reason);
  };
  const only = (reason) => ({ rows: [], skips: [reason] });
  if (session.voided_at !== null) return { rows: [], skips: [] };
  if (parseInstant(String(session.completed_at)) !== session.completed_at) return only("invalid_instant");
  const bytes = (value) => (typeof value === "string" ? Buffer.byteLength(value) : value.length);
  if ([session.changed_files_json, session.changed_file_changes_json].some((v) => bytes(v) > K * 6003 + 2))
    return only("oversized");

  const strings = list(session.changed_files_json, note).filter((item) => {
    if (typeof item === "string") return true;
    note("invalid_path");
    return false;
  });
  const changed = [];
  for (const item of strings) {
    const exact = exactOf(item);
    if (exact === undefined) note("invalid_path");
    else if (!changed.includes(exact)) changed.push(exact);
  }
  const items = [];
  for (const item of list(session.changed_file_changes_json, note)) {
    const shaped =
      item !== null &&
      typeof item === "object" &&
      typeof item.path === "string" &&
      (!("previousPath" in item) || typeof item.previousPath === "string");
    const to = shaped ? exactOf(item.path) : undefined;
    const from = shaped && "previousPath" in item ? exactOf(item.previousPath) : null;
    if (to === undefined || from === undefined) note("invalid_path");
    else items.push({ to, from, renamed: item.status === "renamed" && from !== null && from !== to });
  }
  const all = [...changed];
  for (const { to, from } of items) for (const end of [to, from]) if (end !== null && !all.includes(end)) all.push(end);
  if (all.length > K) return only("oversized");

  let status = "not_supplied";
  if (session.verification_json !== null) {
    try {
      const value = JSON.parse(session.verification_json);
      const given = value === null ? undefined : value.status;
      if (typeof given === "string") status = given;
      else if (given !== undefined && given !== null) note("invalid_json");
    } catch {
      note("invalid_json");
    }
  }
  const renamed = items.filter((item) => item.renamed);
  const rows = all.map((path) => {
    const from = [...new Set(renamed.filter((item) => item.to === path).map((item) => item.from))];
    const rank = [changed.includes(path) ? 0 : 1, renamed.some((item) => item.from === path) ? 1 : 0, path];
    return { path, rank, from, key: keyOf(path) };
  });
  const beats = (a, b) =>
    a.rank[0] !== b.rank[0]
      ? a.rank[0] < b.rank[0]
      : a.rank[1] !== b.rank[1]
        ? a.rank[1] < b.rank[1]
        : Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)) < 0;
  return {
    skips,
    rows: rows.map((row) => ({
      session_id: session.id,
      project_id: session.project_id,
      path_exact: row.path,
      path_key: row.key,
      key_hash: hashOf(session.project_id, row.key, bits),
      exact_hash: hashOf(session.project_id, row.path, bits),
      key_head: rows.some((other) => other.key === row.key && beats(other, row)) ? 0 : 1,
      role: row.rank[0] === 0 ? "changed" : "rename",
      rename_from_path: row.from.length === 1 && Buffer.byteLength(row.from[0]) <= 4096 ? row.from[0] : null,
      file_count: strings.length,
      completed_at: new Date(session.completed_at).getTime(),
      session_walk_seq: session.walk_seq,
      verification_status: status,
      confirmed: session.changed_files_confirmed,
    })),
  };
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const sorted = (rows, ...fields) =>
  [...rows].sort((a, b) => fields.reduce((order, field) => order || compare(a[field], b[field]), 0));

export function truth(sessions, { K, bits = 48 }) {
  const rows = [];
  const skips = [];
  for (const session of sessions) {
    const own = sessionTruth(session, { K, bits });
    rows.push(...own.rows);
    skips.push(
      ...own.skips.map((reason) => ({ entity_id: session.id, reason, project_id: session.project_id })),
    );
  }
  // A Session counts for a key when it lists some spelling of it and lists at most 20 names.
  const stats = new Map();
  for (const session of sessions) {
    const own = rows.filter((row) => row.session_id === session.id && row.role === "changed" && row.file_count <= 20);
    for (const key of new Set(own.map((row) => row.path_key))) {
      const at = JSON.stringify([session.project_id, key]);
      const { verification_status: status, completed_at: time } = own[0];
      const held = stats.get(at) ?? {
        project_id: session.project_id,
        path_key: key,
        session_count: 0,
        failed_count: 0,
        not_run_count: 0,
        last_changed_at: -Infinity,
      };
      held.session_count += 1;
      if (status === "failed") held.failed_count += 1;
      if (status === "not_run") held.not_run_count += 1;
      held.last_changed_at = Math.max(held.last_changed_at, time);
      stats.set(at, held);
    }
  }
  return {
    rows: sorted(rows, "session_id", "path_exact"),
    stats: sorted([...stats.values()], "project_id", "path_key"),
    skips: sorted(skips, "entity_id", "reason"),
  };
}
