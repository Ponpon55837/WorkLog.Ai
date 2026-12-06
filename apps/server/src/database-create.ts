import { lstatSync } from "node:fs";
import { createDatabaseFile } from "@work-intelligence/storage";
import { classifyFileError } from "@work-intelligence/shared/file-identity";
import type { DatabasePreflightResult } from "./database-preflight.js";

const ALREADY_THERE: DatabasePreflightResult = Object.freeze({ status: "unreadable", detail: "EEXIST" });

function errorCode(error: unknown): string | undefined {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

function failureFor(error: unknown, path: string): DatabasePreflightResult {
  const kind = classifyFileError(error, path);
  const status = kind === "denied" || kind === "offline" ? kind : "unreadable";
  return { status, detail: errorCode(error) ?? "UNKNOWN" };
}

// Returns undefined only when THIS call created the database (published whole, so kept even if the start then fails);
// anything already at the path, even one another process publishes first, is reported as EEXIST. Files left at its name
// without it stop the creation itself (`createDatabaseFile`: DATABASE_NEEDS_RECOVERY, reported unreadable). The new file
// is built aside and published whole, so a failure leaves nothing at the path and nothing there is ever removed here.
export function createDatabaseIfMissing(path: string): DatabasePreflightResult | undefined {
  try {
    lstatSync(path);
    return ALREADY_THERE;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") return failureFor(error, path);
  }
  try {
    return createDatabaseFile(path) ? undefined : ALREADY_THERE;
  } catch (error) {
    return failureFor(error, path);
  }
}
