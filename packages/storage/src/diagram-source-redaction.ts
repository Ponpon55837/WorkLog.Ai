import { parseArchitectureDiagram } from "@work-intelligence/schema";
import { redactText, redactValue } from "./secret-redaction.js";

/**
 * Masking can make a field longer than its limit only by a marker longer than the secret it hides. Cutting it could
 * leave half a marker or change what the next pass sees, so the field becomes its first marker, which is stable.
 */
function fit(masked: string, limit: number): string {
  return masked.length <= limit ? masked : /\[REDACTED:[a-z_]+\]/.exec(masked)![0];
}

export function redactArchitectureDiagramSource(source: string) {
  const diagram = parseArchitectureDiagram(source);
  if (!diagram) throw new Error("Invalid architecture diagram.");
  const masked = redactValue(diagram);
  for (const [index, node] of masked.value.nodes.entries()) {
    node.label = fit(node.label, 200);
    if (node.description) node.description = fit(node.description, 1_000);
    // A masked path no longer identifies a source file; omit it rather than expose a fabricated location.
    if (node.source && redactText(diagram.nodes[index]!.source!.path).redactions.total > 0) delete node.source;
  }
  for (const group of masked.value.groups) {
    group.label = fit(group.label, 200);
    if (group.description) group.description = fit(group.description, 1_000);
  }
  for (const edge of masked.value.edges) if (edge.label) edge.label = fit(edge.label, 200);
  for (const path of masked.value.paths) path.label = fit(path.label, 200);
  const value = JSON.stringify(masked.value);
  if (!parseArchitectureDiagram(value)) throw new Error("Invalid masked architecture diagram.");
  return { value, redactions: masked.redactions };
}

export function redactDiagramSource(source: string, kind: string) {
  return kind === "architecture" ? redactArchitectureDiagramSource(source) : redactText(source);
}
