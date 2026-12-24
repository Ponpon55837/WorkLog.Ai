import { addedLength } from "../../packages/core/src/index.js";

/** What an answer that was sent keeps from its rows: its list's frame and the `server` status the dispatcher adds. */
export function sentFrame(frame: number, value: object): number {
  return frame + ("server" in value ? addedLength({ server: value.server }) : 0);
}
