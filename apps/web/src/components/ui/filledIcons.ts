import { PhCircleHalf, PhXCircle } from "@phosphor-icons/vue";
import { h, type FunctionalComponent } from "vue";

// A result that needs attention is filled so that it carries more weight than the bold outlines around it.
export const PhCircleHalfFill: FunctionalComponent = () => h(PhCircleHalf, { weight: "fill" });
export const PhXCircleFill: FunctionalComponent = () => h(PhXCircle, { weight: "fill" });
