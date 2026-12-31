/**
 * Sends a write under an id of its own. A write whose answer never came is sent again under the same id, so the server
 * can tell the second sending of one operation from another operation that says the same.
 */
export function createOperationIds() {
  const unanswered = new Map<string, string>();

  return async function sendOnce<T>(write: object, send: (operationId: string) => Promise<T>): Promise<T> {
    const said = JSON.stringify(write);
    const operationId = unanswered.get(said) ?? crypto.randomUUID();
    unanswered.set(said, operationId);
    const answer = await send(operationId);
    unanswered.delete(said);
    return answer;
  };
}
