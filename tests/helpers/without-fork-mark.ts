/** Where an answer says `title` in an object that holds no key about a fork and is under none. */
export function withoutForkMark(value: unknown, title: string, path = ""): string[] {
  if (typeof value !== "object" || value === null || path.toLowerCase().includes("fork")) return [];
  const entries = Object.entries(value);
  const own = [...Object.keys(value), ...Object.keys((value as { metadata?: object }).metadata ?? {})];
  if (own.some((key) => key.startsWith("fork"))) return [];
  return entries.flatMap(([key, held]) => {
    const at = Array.isArray(value) ? `${path}[]` : `${path}.${key}`;
    if (typeof held === "string") return held.includes(title) ? [at] : [];
    return withoutForkMark(held, title, at);
  });
}
