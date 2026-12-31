import { ATTENTION_KINDS, ATTENTION_ROW_LIMIT } from "@work-intelligence/core";
import { z } from "zod";
import { cursorSchema } from "./cursor.js";

export const attentionQuerySchema = z
  .object({
    projectId: z.string().min(1).max(300).optional(),
    kind: z.enum(ATTENTION_KINDS).optional(),
    view: z.enum(["visible", "suppressed"]).optional(),
    rows: z.coerce.number().int().min(1).max(ATTENTION_ROW_LIMIT).optional(),
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    sourceId: z.string().min(1).max(300).optional(),
  })
  .strict()
  .refine(({ rows, cursor, limit }) => rows === undefined || (cursor === undefined && limit === undefined), {
    message: "rows goes with neither cursor nor limit.",
    path: ["rows"],
  })
  .refine(
    ({ sourceId, projectId, kind, ...list }) =>
      sourceId === undefined ||
      (projectId !== undefined && kind !== undefined && Object.values(list).every((value) => value === undefined)),
    { message: "sourceId goes with projectId and kind, and with nothing else.", path: ["sourceId"] },
  );

export const updateAttentionPreferenceSchema = z
  .object({
    projectId: z.string().min(1).max(300),
    kind: z.enum(ATTENTION_KINDS),
    sourceId: z.string().min(1).max(300),
    sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1),
    action: z.enum(["snooze", "hide", "restore"]),
  })
  .strict();
