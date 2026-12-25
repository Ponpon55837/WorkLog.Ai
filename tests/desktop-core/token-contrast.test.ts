import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// WCAG 2 contrast of the pairs the UI draws, computed from the token values themselves.
const css = readFileSync(
  fileURLToPath(new URL("../../packages/ui-tokens/tokens.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const block = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
const tokens = new Map(
  [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1] as string, (match[2] as string).trim()]),
);

type Rgba = [number, number, number, number];

const toGamma = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const toLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const clamp = (x: number): number => Math.min(1, Math.max(0, x));

function fromOklch(lightness: number, chroma: number, hue: number): Rgba {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    clamp(toGamma(clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s))),
    clamp(toGamma(clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s))),
    clamp(toGamma(clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))),
    1,
  ];
}

function colour(value: string): Rgba {
  let match = /^var\(--([\w-]+)\)$/.exec(value);
  if (match) return token(match[1] as string);
  match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (match) return fromOklch(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^#([\da-f]{6})$/i.exec(value);
  if (match) {
    const hex = match[1] as string;
    const channel = (at: number): number => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), 1];
  }
  match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (match) return [Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255, Number(match[4])];
  match = /^color-mix\(in srgb, (var\([^)]+\)) ([\d.]+)%, transparent\)$/.exec(value);
  if (match) {
    const [r, g, b] = colour(match[1] as string);
    return [r, g, b, Number(match[2]) / 100];
  }
  throw new Error(`unsupported colour: ${value}`);
}

function token(name: string): Rgba {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`unknown token: --${name}`);
  return colour(value);
}

function over(top: Rgba, under: Rgba): Rgba {
  const mix = (at: 0 | 1 | 2): number => top[at] * top[3] + under[at] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

function luminance([r, g, b]: Rgba): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** Contrast of `foreground` over the `layers`, listed from the bottom up. */
function ratio(foreground: Rgba, layers: Rgba[]): number {
  const under = layers.reduce((below, layer) => over(layer, below), [0, 0, 0, 1] as Rgba);
  const [high, low] = [luminance(over(foreground, under)), luminance(under)].sort((a, b) => b - a) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const TEXT = 4.5;
const GRAPHIC = 3;
const surfaces = ["bg-canvas", "bg-surface", "bg-muted"];
const tones = ["accent", "success", "attention", "danger", "done"];

const pairs: [string, string[], number][] = [
  ...["fg", "fg-muted", ...tones].flatMap((fg) => surfaces.map((bg): [string, string[], number] => [fg, [bg], TEXT])),
  ...tones.flatMap((tone) => surfaces.map((bg): [string, string[], number] => [tone, [bg, `${tone}-soft`], TEXT])),
  ...["fg", "fg-muted"].flatMap((fg) =>
    surfaces.map((bg): [string, string[], number] => [fg, [bg, "accent-soft"], TEXT]),
  ),
  ["fg-on-accent", ["accent"], TEXT],
  ["fg-on-accent", ["danger"], TEXT],
  ["fg", ["bg-surface", "neutral-soft"], TEXT],
  ["fg", ["bg-surface", "attention-counter"], TEXT],
  ...surfaces.map((bg): [string, string[], number] => ["border-strong", [bg], GRAPHIC]),
];

describe("token contrast", () => {
  it.each(pairs)("--%s over %j reaches %s:1", (foreground, layers, minimum) => {
    expect(ratio(token(foreground), layers.map(token))).toBeGreaterThanOrEqual(minimum);
  });

  it.each([1, 2, 3, 4, 5, 6])("diagram tone %i is readable on its own 8% tint over the well", (tone) => {
    const [r, g, b] = token(`diagram-tone-${tone}`);
    expect(ratio([r, g, b, 1], [token("bg-canvas"), [r, g, b, 0.08]])).toBeGreaterThanOrEqual(TEXT);
  });
});
