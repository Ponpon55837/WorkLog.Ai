/* global URL */
// Reads packages/ui-tokens/tokens.css and prints the WCAG 2 contrast of the pairs the UI draws. Exit 1 when one is too low.
import { readFileSync } from "node:fs";
import process from "node:process";

const css = readFileSync(new URL("../../../../packages/ui-tokens/tokens.css", import.meta.url), "utf8");
const block = /:root\s*\{([^}]*)\}/.exec(css)[1];
const tokens = new Map([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

const clamp = (x) => Math.min(1, Math.max(0, x));
const toGamma = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const toLinear = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

function oklch(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => toGamma(clamp(x)));
}

/** [r, g, b, alpha] in gamma-encoded sRGB. */
function color(value) {
  let m;
  if ((m = /^var\(--([\w-]+)\)$/.exec(value))) return color(tokens.get(m[1]));
  if ((m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value))) return [...oklch(+m[1], +m[2], +m[3]), 1];
  if ((m = /^#([\da-f]{6})$/i.exec(value)))
    return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).concat(1);
  if ((m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value))) return [m[1] / 255, m[2] / 255, m[3] / 255, +m[4]];
  if ((m = /^color-mix\(in srgb, (var\([^)]+\)) ([\d.]+)%, transparent\)$/.exec(value)))
    return [...color(m[1]).slice(0, 3), +m[2] / 100];
  throw new Error(`unsupported colour: ${value}`);
}
const over = (top, under) => top.slice(0, 3).map((x, i) => x * top[3] + under[i] * (1 - top[3]));
const layer = (names) => names.reduce((under, name) => over(color(tokens.get(name)), under), [0, 0, 0]);
const luminance = (rgb) => rgb.map(toLinear).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
function ratio(fg, layers) {
  const under = layer(layers);
  const [hi, lo] = [luminance(over(color(tokens.get(fg)), under)), luminance(under)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = 4.5;
const GRAPHIC = 3;
const surfaces = ["bg-canvas", "bg-surface", "bg-muted"];
const tones = ["accent", "success", "attention", "danger", "done"];
const rows = [
  ...["fg", "fg-muted", ...tones].flatMap((fg) => surfaces.map((bg) => [fg, [bg], TEXT])),
  ...tones.flatMap((tone) => surfaces.map((bg) => [tone, [bg, `${tone}-soft`], TEXT])),
  ...["fg", "fg-muted"].flatMap((fg) => surfaces.map((bg) => [fg, [bg, "accent-soft"], TEXT])),
  ["fg-on-accent", ["accent"], TEXT],
  ["fg-on-accent", ["danger"], TEXT],
  ["fg", ["bg-surface", "neutral-soft"], TEXT],
  ["fg", ["bg-surface", "attention-counter"], TEXT],
  ...[1, 2, 3, 4, 5, 6].map((n) => [`diagram-tone-${n}`, ["bg-canvas"], TEXT]),
  ...surfaces.map((bg) => ["border-strong", [bg], GRAPHIC]),
  ...surfaces.map((bg) => ["border", [bg], 0]),
];
let failed = 0;
console.log("| 前景 | 底（由下往上疊） | 對比 | 門檻 | 結果 |\n| --- | --- | ---: | ---: | --- |");
for (const [fg, layers, need] of rows) {
  const value = ratio(fg, layers);
  const ok = value >= need;
  if (!ok) failed += 1;
  console.log(
    `| \`${fg}\` | ${layers.map((x) => `\`${x}\``).join(" + ")} | ${value.toFixed(2)} | ${need || "裝飾"} | ${need ? (ok ? "過" : "**不過**") : "不適用"} |`,
  );
}
console.log(`\n${rows.length} 組，${failed} 組不過。`);
process.exitCode = failed ? 1 : 0;
