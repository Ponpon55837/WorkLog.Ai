import type { DatabaseSync } from "node:sqlite";
import type { HeadObservation } from "./git-witness.js";
import { readServerFact, serverFact, type ServerFact } from "./server-facts.js";
import { isCommitSha } from "./session-record-codecs.js";

/** Where the work began, as the server observed it: the checkout label, and what its HEAD showed then. */
export type StartSource = {
  ref: string;
  headCommit?: string;
  branch?: string;
  observedAt: string;
};

export const START_SOURCE_FIELD = "startSource";

export function readStartSource(db: DatabaseSync, sessionId: string): StartSource | undefined {
  const details = readServerFact(db, sessionId, START_SOURCE_FIELD);
  if (!details) return undefined;
  const { ref, headCommit, branch, observedAt } = details;
  if (typeof ref !== "string" || typeof observedAt !== "string") return undefined;
  return {
    ref,
    observedAt,
    ...(typeof headCommit === "string" && isCommitSha(headCommit) ? { headCommit: headCommit.toLowerCase() } : {}),
    ...(typeof branch === "string" ? { branch } : {}),
  };
}

/** The note of where the work began: only an observation can be one, so a claim is never written as a start. */
export function startSourceNote(head: HeadObservation, observedAt: string): ServerFact {
  const source: StartSource = {
    ref: head.checkout,
    ...(head.commitSha === undefined ? {} : { headCommit: head.commitSha }),
    ...(head.branch === undefined ? {} : { branch: head.branch }),
    observedAt,
  };
  return serverFact({
    type: "note",
    summary: "已記錄開工時伺服器觀察到的 checkout 與 Git 起點；完成時保留。",
    details: {
      field: START_SOURCE_FIELD,
      ref: source.ref,
      ...(source.headCommit === undefined ? {} : { headCommit: source.headCommit }),
      ...(source.branch === undefined ? {} : { branch: source.branch }),
      observedAt: source.observedAt,
    },
    occurredAt: source.observedAt,
  });
}
