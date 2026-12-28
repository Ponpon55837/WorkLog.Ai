import { PhCircleHalf, PhDotOutline, PhXCircle } from "@phosphor-icons/vue";
import { h, type FunctionalComponent } from "vue";

// A result that needs attention is filled so that it carries more weight than the bold outlines around it.
export const PhCircleHalfFill: FunctionalComponent = (_, { attrs }) => h(PhCircleHalf, { ...attrs, weight: "fill" });
export const PhDotOutlineFill: FunctionalComponent = (_, { attrs }) => h(PhDotOutline, { ...attrs, weight: "fill" });
export const PhXCircleFill: FunctionalComponent = (_, { attrs }) => h(PhXCircle, { ...attrs, weight: "fill" });
