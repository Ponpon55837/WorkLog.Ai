import { MAX_CHANGED_PATH_LENGTH } from "@work-intelligence/core";
import { z } from "zod";
import { cursorSchema } from "./cursor.js";

export const FILE_HISTORY_PATH_LIMIT = 3;
export const FILE_HISTORY_SESSION_LIMIT = 10;

/** Relative, either separator, no parent segments, drive, UNC or home prefix, no control characters. */
export function isRepositoryRelativePath(value: string): boolean {
  const path = value.replace(/\\/g, "/");
  const control = [...path].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
  if (control || path.startsWith("/") || path.startsWith("~") || /^[a-z]:/i.test(path)) {
    return false;
  }
  return !path.split("/").some((segment) => segment === "..");
}

export const fileHistoryQuerySchemaBase = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    paths: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(MAX_CHANGED_PATH_LENGTH)
          .refine(isRepositoryRelativePath, "Paths must be repository-relative, without '..' segments."),
      )
      .min(1)
      .max(FILE_HISTORY_PATH_LIMIT),
    match: z.enum(["key", "exact"]).optional(),
    limit: z.number().int().min(1).max(FILE_HISTORY_SESSION_LIMIT).optional(),
    cursor: cursorSchema.optional(),
  })
  .strict();

export const fileHistoryQuerySchema = fileHistoryQuerySchemaBase.refine(
  (query) => query.cursor === undefined || query.paths.length === 1,
  { message: "cursor pages one path; pass exactly one path with it.", path: ["cursor"] },
);
