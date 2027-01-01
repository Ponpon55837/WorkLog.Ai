import { parseArchitectureDiagram, type ArchitectureDiagram } from "@work-intelligence/schema";
import {
  combineRedactionSummaries,
  redactJsonText,
  redactStoredText,
  redactText,
  type CopiedBlocks,
  type RedactedText,
} from "./secret-redaction.js";

/** The schema's limits; masking keeps a value within its limit by turning its tail into one marker. */
const DIAGRAM_LIMITS: Readonly<Record<string, number>> = { label: 200, description: 1_000 };
const STRIPPED_PATH = Symbol("stripped source path");

/**
 * Every string of a diagram is its own text field, as it always was: ids and references are structure, so a match
 * never runs from one string into the next. A diagram a write makes is new text, each string authorised whole; one
 * read back later (export, import, db:redact) is read by the content rules alone.
 */
function maskArchitectureDiagram(diagram: ArchitectureDiagram, mask: typeof redactStoredText): RedactedText {
  const found: RedactedText["redactions"][] = [];
  const masked: unknown = JSON.parse(JSON.stringify(diagram), (key, value: unknown) => {
    if (typeof value === "string") {
      const result = mask(value, Object.hasOwn(DIAGRAM_LIMITS, key) ? DIAGRAM_LIMITS[key] : undefined);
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

/** A diagram one write makes: new text. */
export function redactNewDiagramSource(source: string, kind: string) {
  if (kind !== "architecture") return redactText(source);
  const diagram = parseArchitectureDiagram(source);
  if (!diagram) throw new Error("Invalid architecture diagram.");
  return maskArchitectureDiagram(diagram, redactText);
}

/**
 * A stored architecture diagram read back later: content rules only, or as new text under the explicit cleanup. One
 * nobody can read is masked as the text it is.
 */
export function redactArchitectureDiagramSource(source: string, blocks = false): RedactedText {
  const diagram = parseArchitectureDiagram(source);
  if (!diagram) return redactJsonText(source, undefined, blocks);
  return maskArchitectureDiagram(diagram, blocks ? redactText : redactStoredText);
}

/** A stored diagram read back later: content rules only, or with its blocks under the explicit cleanup. */
export function redactStoredDiagramSource(source: string, kind: string, blocks: boolean | CopiedBlocks = false) {
  // A copy of a hidden block (`hideSessionCopies`): each string of the diagram is read for it, as a JSON document's are.
  if (typeof blocks === "function") {
    return kind === "architecture"
      ? redactJsonText(source, undefined, blocks)
      : redactStoredText(source, undefined, blocks);
  }
  if (kind === "architecture") return redactArchitectureDiagramSource(source, blocks);
  return redactStoredText(source, undefined, blocks);
}
