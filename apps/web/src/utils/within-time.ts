/** What `wait` resolves to, or false when it has not by then. */
export async function withinTime(wait: Promise<boolean>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, milliseconds, false)));
  try {
    return await Promise.race([wait, late]);
  } finally {
    clearTimeout(timer);
  }
}
