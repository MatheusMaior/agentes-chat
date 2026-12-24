import type { AccessoryName, AgentColorName, EyeStyle } from "../agent/engine.js";

/*
 * What the usage pictures (`posters.ts`) are told: numbers and words, nothing that draws, so the shared client makes them.
 */

export const POSTERS = ["city", "team", "night", "receipt"] as const;
export type PosterId = (typeof POSTERS)[number];

export interface PosterAgent {
  id: string;
  name: string;
  color: AgentColorName;
  eyes?: EyeStyle;
  accessory?: AccessoryName | "none";
  /** Its part of the period's tokens, 0 to 1. */
  share: number;
  tokens: number;
  /** Unknown from an older server. */
  responses?: number;
  /** Its tokens by day, and its answers at each hour from midnight to 6. */
  days: readonly number[];
  night: readonly number[];
}

export interface PosterData {
  /** The biggest first, as many as the pictures have room for; what the others used is `rest`. */
  agents: readonly PosterAgent[];
  rest: { tokens: number; responses: number } | null;
  tokens: number;
  responses: number;
  days: readonly number[];
  /** The day that used the most. */
  record: number;
  /** Every agent's answers at each hour from midnight to 6. */
  night: readonly number[];
  words: PosterWords;
}

/** Every word of the pictures, in the person's language; numbers through the language's own formats. */
export interface PosterWords {
  workspace: string;
  period: string;
  number: (n: number) => string;
  tokens: (n: number) => string;
  percent: (share: number) => string;
  /** Under the total: what it counts, then the period's answers. */
  unit: string;
  line: string;
  /** What it would cost through the API; null: the person doesn't see money. */
  cost: string | null;
  record: string;
  recordDay: string;
  recordTokens: string;
  /** Who carried the team, by name or not, and how much of its answers that is. */
  lead: string;
  leadAnonymous: string;
  leadLine: string | null;
  /** An agent without its name: "Agente 2". */
  agent: (n: number) => string;
  others: string;
  night: string;
  /** Midnight to 6, one each. */
  hours: readonly string[];
  receipt: {
    title: string;
    bill: string;
    agent: string;
    responses: string;
    tokens: string;
    night: string;
    cost: string;
    sleep: string;
    total: string;
    thanks: string;
  };
}
