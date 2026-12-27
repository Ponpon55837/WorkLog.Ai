// The one key of a file among its project's (#659), written apart from the product's `normalizePath`: by whole segments,
// with nothing shared.
const segmentsOf = (path: string): string[] => {
  const parts = path.replace(/\p{Surrogate}/gu, "\ufffd").split(/[\\/]+/);
  while (parts[0] === "." && parts.length > 1) parts.shift();
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  return parts;
};

const folded = (part: string): string => part.normalize("NFC").toLowerCase().normalize("NFC");

/** Empty for what names no file: nothing, the root itself, or a text with U+0000. */
export function fileKeyTruth(path: string, project?: { name: string; root: string }): string {
  if (path.includes("\0")) return "";
  const written = segmentsOf(path.trim()).join("/");
  const parts = segmentsOf(written.replace(/#L\d+.*$/i, "").replace(/:\d+(?::\d+)?$/, "")).map(folded);
  const below = (prefix: string): string[] | undefined => {
    const above = segmentsOf(prefix).map(folded);
    return above.join("") !== "" && above.every((part, at) => part === parts[at])
      ? parts.slice(above.length)
      : undefined;
  };
  const underName = project && below(project.name);
  return ((project && below(project.root)) ?? (underName?.length ? underName : parts)).join("/");
}
