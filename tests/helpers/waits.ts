// The named waits of a test. A number of milliseconds is no proof that another process or event has happened: wait for
// the condition, or let the test bring it about. The lint refuses a bare `setTimeout(resolve, ms)` in a test.

const timer = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The queued tasks and I/O callbacks run first; no time is waited for. */
export const nextTask = (): Promise<void> => timer(0);

/** Between two looks of a loop that ends on a condition. */
export const betweenPolls = (ms: number): Promise<void> => timer(ms);

/** Returns once `Date.now()` has moved, so what is stamped next is later than what was stamped before. */
export async function clockAdvances(): Promise<void> {
  const from = Date.now();
  while (Date.now() <= from) await timer(1);
}

/** Real time passes, for what nothing can signal. `_why` says, at the call, what the time is for. */
export const letPass = (ms: number, _why: string): Promise<void> => timer(ms);
