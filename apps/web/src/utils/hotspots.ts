import type { Hotspot } from "@work-intelligence/core";

export function hotspotKey(item: Hotspot): string {
  return `${item.projectId}:${item.path}`;
}
