import { CURSOR_MAX_LENGTH } from "@work-intelligence/core";
import { z } from "zod";

/** A keyset cursor: base64url, at most as long as the longest cursor any list can write (computed from the lists). */
export const cursorSchema = z
  .string()
  .min(1)
  .max(CURSOR_MAX_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/);
