import { createHash } from "node:crypto";

/** 48 bits of a text within a project. Part of the projection's version: another function means another version. */
export type PathHash = (projectId: string, text: string) => number;

/** The hash of `key_hash` and `exact_hash`; a reader seeks by it and checks the text. */
export const pathHash: PathHash = (projectId, text) =>
  createHash("sha256").update(`${projectId}\0${text}`, "utf8").digest().readUIntBE(0, 6);
