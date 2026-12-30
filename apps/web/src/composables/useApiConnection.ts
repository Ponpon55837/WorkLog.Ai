import type { ChangePosition } from "@work-intelligence/core";
import { readonly, ref } from "vue";

const apiOfflineState = ref(false);

let hearPosition: ((position: ChangePosition) => void) | undefined;

/** Hands the listener the change position of every API answer from here on, in place of the listener before it. */
export function listenForPositions(listener: typeof hearPosition): void {
  hearPosition = listener;
}

export function tellPosition(position: ChangePosition): void {
  hearPosition?.(position);
}

export function updateApiConnection(isOnline: boolean): void {
  apiOfflineState.value = !isOnline;
}

export function useApiConnection(): { isApiOffline: Readonly<typeof apiOfflineState> } {
  return { isApiOffline: readonly(apiOfflineState) };
}
