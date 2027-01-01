import {
  computed,
  inject,
  onBeforeUnmount,
  useId,
  watch,
  type ComputedRef,
  type InjectionKey,
  type MaybeRefOrGetter,
  toValue,
} from "vue";
import { overLimitText } from "../../utils/text-limits";

export const fieldDescriptionKey: InjectionKey<ComputedRef<string | undefined>> = Symbol("ui-field-description");
/** Hands the field what is wrong with one control in it; an empty message takes it back. */
export const fieldProblemKey: InjectionKey<(control: string, problem: string) => void> = Symbol("ui-field-problem");

export function useFieldDescription(): ComputedRef<string | undefined> {
  return inject(
    fieldDescriptionKey,
    computed(() => undefined),
  );
}

/**
 * Keeps all of a text that is too long, says so in the field, and holds back the form around it. `stored` is the text
 * already kept: a save leaves it alone, so an old one that is too long does not hold back the other fields.
 */
export function useLengthLimit(
  control: MaybeRefOrGetter<HTMLInputElement | HTMLTextAreaElement | null>,
  text: () => string,
  limits: () => { maxlength?: number; stored?: string },
): void {
  const id = useId();
  const report = inject(fieldProblemKey, () => undefined);
  const problem = computed(() => {
    const { maxlength, stored } = limits();
    return maxlength === undefined || text().trim() === stored?.trim() ? "" : overLimitText(text(), maxlength);
  });

  watch(problem, (message) => report(id, message), { immediate: true });
  watch([problem, () => toValue(control)], ([message, element]) => element?.setCustomValidity(message), {
    flush: "post",
  });
  onBeforeUnmount(() => report(id, ""));
}
