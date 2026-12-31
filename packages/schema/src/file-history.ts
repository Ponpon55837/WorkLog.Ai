import { z } from "zod";
import { cursorSchema } from "./cursor.js";
import { repositoryPathSchema } from "./repository-path-schema.js";

export const FILE_HISTORY_PATH_LIMIT = 3;
export const FILE_HISTORY_SESSION_LIMIT = 10;

export const fileHistoryQuerySchemaBase = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    paths: z.array(repositoryPathSchema).min(1).max(FILE_HISTORY_PATH_LIMIT),
    match: z.enum(["key", "exact"]).optional(),
    limit: z.number().int().min(1).max(FILE_HISTORY_SESSION_LIMIT).optional(),
    cursor: cursorSchema.optional(),
  })
  .strict();

export const fileHistoryQuerySchema = fileHistoryQuerySchemaBase.refine(
  (query) => query.cursor === undefined || query.paths.length === 1,
  { message: "cursor pages one path; pass exactly one path with it.", path: ["cursor"] },
);
