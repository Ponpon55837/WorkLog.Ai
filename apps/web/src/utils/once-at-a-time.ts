import type { Ref } from "vue";

/** Runs `task` for `id` unless one for it is under way already; `running` names those, for their buttons to show. */
export async function onceAtATime(running: Ref<string[]>, id: string, task: () => Promise<void>): Promise<void> {
  if (running.value.includes(id)) return;
  running.value = [...running.value, id];
  try {
    await task();
  } finally {
    running.value = running.value.filter((other) => other !== id);
  }
}
