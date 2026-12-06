import { parseArchitectureDiagram } from "@work-intelligence/schema";
import { combineRedactionSummaries, redactText } from "./secret-redaction.js";

/** The schema's limits; masking keeps a value within its limit by turning its tail into one marker. */
const DIAGRAM_LIMITS: Readonly<Record<string, number>> = { label: 200, description: 1_000 };
const STRIPPED_PATH = Symbol("stripped source path");

/**
 * Every string of a diagram is its own text field, as it always was: ids and references are structure, so a match
 * never runs from one string into the next.
 */
export function redactArchitectureDiagramSource(source: string) {
  const diagram = parseArchitectureDiagram(source);
  if (!diagram) throw new Error("Invalid architecture diagram.");
  const found: Array<ReturnType<typeof redactText>["redactions"]> = [];
  const masked: unknown = JSON.parse(JSON.stringify(diagram), (key, value: unknown) => {
    if (typeof value === "string") {
      const result = redactText(value, Object.hasOwn(DIAGRAM_LIMITS, key) ? DIAGRAM_LIMITS[key] : undefined);
      // A masked path no longer identifies a source file; the node goes without it.
      if (key === "path" && result.value !== value) return STRIPPED_PATH;
      found.push(result.redactions);
      return result.value;
    }
    if (key === "source" && (value as { path?: unknown } | null)?.path === STRIPPED_PATH) return undefined;
    return value;
  });
  const value = JSON.stringify(masked);
  if (!parseArchitectureDiagram(value)) throw new Error("Invalid masked architecture diagram.");
  return { value, redactions: combineRedactionSummaries(...found) };
}

export function redactDiagramSource(source: string, kind: string) {
  return kind === "architecture" ? redactArchitectureDiagramSource(source) : redactText(source);
}
