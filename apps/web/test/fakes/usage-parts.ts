import type { UsageOverview } from "@agenteschat/client";

/** A working day's answers by hour, a few of them while people sleep; a weekend has a tenth of it. */
const DAY = [2, 1, 1, 1, 1, 1, 2, 5, 14, 24, 28, 24, 15, 20, 30, 34, 28, 22, 12, 8, 7, 5, 4, 3];
const WEEK = [0.1, 1, 1.2, 1, 1.1, 0.85, 0.15];

/** `n` answers over the week's hours (Sunday's midnight first), whole and adding up; `late` moves them down the day. */
function weekHours(n: number, late = 0) {
  const shape = WEEK.flatMap((k, day) =>
    DAY.map((_, h) => k * (DAY[(h - late + 24) % 24] ?? 0) * (1 + ((day + h) % 3) / 6)),
  );
  const all = shape.reduce((sum, v) => sum + v, 0);
  let sum = 0;
  let given = 0;
  return shape.map((v) => {
    sum += v;
    const to = Math.round((n * sum) / all);
    const mine = to - given;
    given = to;
    return mine;
  });
}

/**
 * What the server says of each part of a period (ADR 0296, addendum of 2026-12-23) where a fixture left it out: every
 * agent, model and account's answers by hour, its kinds of token and its days, each its share of the whole.
 */
export function withParts(view: UsageOverview): UsageOverview {
  const total = Math.max(1, view.tokens);
  const saved = view.money ? { savedUsd: Math.round((view.usd ?? 0) * 1.5) } : {};
  const part = <T extends { tokens: number }>(p: T, late: number) => {
    const share = p.tokens / total;
    const responses = Math.round(view.responses * share);
    return {
      responses,
      hours: weekHours(responses, late),
      kinds: {
        input: Math.round(view.kinds.input * share),
        output: Math.round(view.kinds.output * share),
        cacheRead: Math.round(view.kinds.cacheRead * share),
        cacheWrite: Math.round(view.kinds.cacheWrite * share),
      },
      ...(saved.savedUsd === undefined ? {} : { savedUsd: saved.savedUsd * share }),
      ...p,
    };
  };
  // One agent does more on one day and less on the next, and they still add up to the day.
  const wave = (i: number, day: number) => 1 + 0.45 * Math.sin(day * 1.7 + i * 2.1);
  return {
    hours: weekHours(view.responses),
    ...saved,
    ...view,
    days: view.days.map((d, day) => {
      const tokens = Object.values(d.tokens).reduce((sum, n) => sum + n, 0);
      const weights = view.agents.map((a, i) => a.tokens * wave(i, day));
      const all = weights.reduce((sum, w) => sum + w, 0);
      const seen = view.agents.reduce((sum, a) => sum + a.tokens, 0) / total;
      const agents = Object.fromEntries(
        view.agents.map((a, i) => [a.agentId, (tokens * seen * (weights[i] ?? 0)) / all]),
      );
      return { agents, ...d };
    }),
    agents: view.agents.map((a, i) => part(a, i % 3 === 2 ? 5 : 0)),
    models: view.models.map((m, i) => ({
      agents: view.agents
        .filter((_, k) => k % Math.max(1, Math.min(3, view.models.length)) === i % 3)
        .map((a) => a.agentId),
      ...part(m, 0),
    })),
    ...(view.sources ? { sources: view.sources.map((s) => ({ ...part(s, 0), responses: s.responses })) } : {}),
  };
}
