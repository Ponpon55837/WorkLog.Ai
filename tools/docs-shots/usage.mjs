// The end-to-end usage answer, spread over the days of the chosen range so that the totals follow it.

const DAY_MS = 86_400_000;

const scale = (tokens, factor) =>
  Object.fromEntries(Object.entries(tokens).map(([key, value]) => [key, Math.round(value * factor)]));

export function usageScan(fixture, range) {
  const days = range === "30d" ? 30 : 7;
  const last = new Date(fixture.daily.at(-1).date);
  const daily = Array.from({ length: days }, (_, index) => {
    const ago = days - 1 - index;
    const input = 90_000 + ((ago * 7) % 11) * 30_000;
    return {
      date: new Date(last.getTime() - ago * DAY_MS).toISOString().slice(0, 10),
      tokens: { input, output: Math.round(input * 0.7), cacheRead: input * 30, cacheCreation: input * 2 },
    };
    // Two quiet days a week.
  }).filter((_, index) => (days - 1 - index) % 7 !== 5 && (days - 1 - index) % 7 !== 6);
  const sum = (key) => daily.reduce((total, day) => total + day.tokens[key], 0);
  const primary = sum("input") + sum("output");
  const factor = primary / fixture.tokens.primary;
  return {
    ...fixture,
    totals: {
      ...fixture.totals,
      ...scale({ turns: fixture.totals.turns, toolCalls: fixture.totals.toolCalls }, factor),
    },
    tokens: {
      ...fixture.tokens,
      input: sum("input"),
      output: sum("output"),
      cacheRead: sum("cacheRead"),
      cacheCreation: sum("cacheCreation"),
      primary,
    },
    models: fixture.models.map((model) => ({
      ...model,
      tokens: scale(model.tokens, factor),
      primary: Math.round(model.primary * factor),
    })),
    daily,
    range: { since: new Date(Date.parse(fixture.range.since) - (days - 7) * DAY_MS).toISOString(), until: null },
  };
}
