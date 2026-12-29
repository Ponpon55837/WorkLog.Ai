/** Browser storage can be missing or blocked (private windows, previews); the preference then lasts one visit. */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Blocked storage only means the preference lasts one visit.
  }
}
