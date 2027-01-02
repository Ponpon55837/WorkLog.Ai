import { NO_PRESSES, isClickMeant, isSameSubject, pointAt, startPress, type PressSubject } from "./press-run";

const CONTROLS = 'button, a[href], summary, [role="button"], [role^="menuitem"], [data-pressable]';

function controlOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(CONTROLS) : null;
}

function subjectOf(target: EventTarget | null): PressSubject {
  const control = controlOf(target);
  const name = control?.dataset["repeat"];
  if (name !== undefined) return { on: name };
  return { on: control ?? target, record: control?.closest<HTMLElement>("[data-subject]")?.dataset["subject"] };
}

export function ignoreStrayPresses(): void {
  let run = NO_PRESSES;
  let keyFirst: PressSubject | undefined;

  window.addEventListener("blur", () => (run = { ...run, downs: [] }));
  window.addEventListener("pointerdown", ({ target }) => (run = pointAt(run, subjectOf(target))), true);
  window.addEventListener("mousedown", ({ detail }) => (run = startPress(run, detail)), true);
  window.addEventListener(
    "click",
    (event) => {
      const meant = !controlOf(event.target) || isClickMeant(run, event, subjectOf(event.target));
      run = { ...run, pressed: false };
      if (meant) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter") return;
      const subject = subjectOf(event.target);
      if (!event.repeat) keyFirst = subject;
      else if (controlOf(event.target) && !isSameSubject(subject, keyFirst)) event.preventDefault();
    },
    true,
  );
}
