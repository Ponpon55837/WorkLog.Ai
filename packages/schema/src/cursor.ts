import { z } from "zod";

const CURSOR_MAX_LENGTH = 400;

export const cursorSchema = z
  .string()
  .min(1)
  .max(CURSOR_MAX_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/);
