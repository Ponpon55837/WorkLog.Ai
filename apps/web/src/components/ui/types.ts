import type { Component } from "vue";

export type IconComponent = Component;

export type Tone = "neutral" | "accent" | "success" | "attention" | "danger" | "done";

export type ChartTone = Tone | "neutral-soft" | "diagram-5" | "diagram-6";

export type SelectOption<T extends string | number = string> = {
  value: T;
  label: string;
  icon?: IconComponent;
  tone?: Tone;
  description?: string;
  count?: number | string;
  disabled?: boolean;
};

export type FilterChip = { key: string; label: string; removeLabel?: string };

export const iconProps = { size: 18 } as const;

export type DateRange = { from: string; to: string };
