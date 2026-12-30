import type { StoreResponder } from "./store-harness.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";

/** Answers a Session's detail with its id and nothing else, which is all these composables read. */
export const sessionDetailResponder: StoreResponder = ({ url }) => {
  const id = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname)?.[1];
  return id ? { session: { id } } : {};
};

/** Opens a Session the way a chosen row does, with `sessionDetailResponder` answering. */
export async function openSession(sessionId: string): Promise<void> {
  await useSessionsStore().openSessionDetail(sessionId, { origin: { kind: "list", ids: [sessionId] } });
}
