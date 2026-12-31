import { boundedText, MAX_CHANGED_PATH_LENGTH } from "@work-intelligence/core";
import { z } from "zod";
import { isRepositoryRelativePath } from "./repository-path.js";

/** Why `path` is refused and how to write it. The web says the same in its own languages (`knowledge.pathOutsideProject`). */
export function outsideProjectMessage(path: string): string {
  return `“${boundedText(path)}” is not a path inside the project. Write it relative to the project root: no leading slash, no ".." segment, no U+0000.`;
}

/** `text`, where it is a path inside the project. */
export function insideProject(text: z.ZodString): z.ZodString {
  return text.refine(isRepositoryRelativePath, { error: ({ input }) => outsideProjectMessage(String(input)) });
}

/** A path as a record holds it, which a read answers and takes back unchanged: never trimmed. */
export const repositoryPathSchema = insideProject(z.string().min(1).max(MAX_CHANGED_PATH_LENGTH));
