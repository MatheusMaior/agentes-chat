import type { ConnectionSecret } from "../connections";
import { json, NativeError, type NativeService, type NativeTool } from "./types";

/**
 * Microsoft Clarity (ADR 0170, addendum of 2026-12-15): one project's dashboard figures through Clarity's Data Export
 * API, connected by the token a project admin makes in Clarity's Data Export settings. The API is one read, the last
 * 1 to 3 days by up to three dimensions, at most 1,000 rows, and 10 calls a day per project, counted by Clarity across
 * every tool holding one of its tokens: so the token is never spent on a check (only its shape is), and the same
 * question asked again within the hour gets the answer already read.
 */

export const CLARITY_API = "https://www.clarity.ms/export-data/api/v1";
/** The dimensions Clarity's Data Export API breaks figures down by, as it spells them. */
export const CLARITY_DIMENSIONS = [
  "Browser",
  "Device",
  "Country/Region",
  "OS",
  "Source",
  "Medium",
  "Campaign",
  "Channel",
  "URL",
] as const;
/** How long an answer stands in for a new call: Clarity's figures move slowly and a project has 10 calls a day. */
export const CLARITY_REUSE_MS = 60 * 60 * 1000;
const REUSED_MAX = 200;

/** Answers already read, by connection and question: shared by every agent of this process. */
const reused = new Map<string, { at: number; data: unknown }>();

const tokenOf = (secret: ConnectionSecret) => {
  const token = secret.apiKey;
  if (!token) throw new NativeError("connector.needs_reconnect", "The Clarity token is missing: reconnect it.");
  return token;
};

/** The token's own claims, read without checking its signature (Clarity checks it): a token is a JWT. */
function claimsOf(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
    return claims && typeof claims === "object" && !Array.isArray(claims) ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The days asked for, 1 to 3; anything else is the last day. */
const daysOf = (v: unknown) => {
  const n = Math.trunc(Number(v));
  return n >= 1 && n <= 3 ? n : 1;
};

/** The dimensions asked for, each once, in order (the input's schema already held them to Clarity's list). */
function dimensionsOf(v: unknown): string[] {
  const out: string[] = [];
  for (const d of Array.isArray(v) ? v : []) {
    const known = CLARITY_DIMENSIONS.find((k) => k === d);
    if (!known) throw new NativeError("connector.refused", `Use only: ${CLARITY_DIMENSIONS.join(", ")}.`);
    if (!out.includes(known)) out.push(known);
  }
  if (out.length > 3) throw new NativeError("connector.refused", "Clarity takes at most 3 dimensions in one call.");
  return out;
}

async function liveInsights(http: typeof fetch, secret: ConnectionSecret, days: number, dimensions: string[]) {
  const url = new URL(`${CLARITY_API}/project-live-insights`);
  url.searchParams.set("numOfDays", String(days));
  for (const [i, d] of dimensions.entries()) url.searchParams.set(`dimension${i + 1}`, d);
  let res: Response;
  try {
    res = await http(url, {
      headers: { authorization: `Bearer ${tokenOf(secret)}`, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new NativeError("connector.failed", "Clarity didn't answer. Try again in a minute.");
  }
  if (res.ok) return (await res.json().catch(() => null)) as unknown;
  if (res.status === 401 || res.status === 403) {
    throw new NativeError(
      "connector.needs_reconnect",
      "Clarity refused the token (removed or expired in Clarity's Data Export settings?): someone who manages connectors reconnects it with a new one.",
    );
  }
  if (res.status === 429) {
    throw new NativeError(
      "connector.rate_limited",
      "This Clarity project's 10 calls for today are used up (Clarity counts every tool holding one of its tokens). Try again tomorrow.",
    );
  }
  if (res.status >= 500) throw new NativeError("connector.failed", "Clarity is busy right now. Try again in a minute.");
  const said = (await res.text().catch(() => "")).slice(0, 300);
  throw new NativeError("connector.refused", `Clarity refused it: ${said ? `"${said}"` : `HTTP ${res.status}`}`);
}

const tools: Record<string, NativeTool> = {
  live_insights: {
    description: [
      "The connected Clarity project's dashboard figures for the last 1 to 3 days (UTC): traffic (sessions, bot sessions, distinct users, pages per session), scroll depth, engagement time, popular pages, referrers, page titles, and frustration signals (dead clicks, rage clicks, excessive scrolling, quick backs, error clicks, script errors).",
      `Break them down by up to 3 dimensions: ${CLARITY_DIMENSIONS.join(", ")}.`,
      "Clarity allows only 10 calls a day per project, shared with every other tool using it: ask for everything you need in one call (all the dimensions at once) rather than several small ones. The same question within the hour gets the answer already read. At most 1,000 rows come back. No session recordings or heatmaps.",
    ].join(" "),
    input: {
      properties: {
        days: { type: "integer", enum: [1, 2, 3], description: "The last 1, 2 or 3 days. Default 1." },
        dimensions: {
          type: "array",
          items: { type: "string", enum: [...CLARITY_DIMENSIONS] },
          maxItems: 3,
          description: "Up to 3 dimensions to break the figures down by, in this order. None: the project's totals.",
        },
      },
    },
    // Page titles, addresses and campaign names come from the site's visitors and pages: read as data.
    external: true,
    async run(input, call) {
      const days = daysOf(input.days);
      const dimensions = dimensionsOf(input.dimensions);
      const key = `${call.connection.id}:${days}:${dimensions.join("|")}`;
      const now = Date.now();
      const kept = reused.get(key);
      if (kept && now - kept.at < CLARITY_REUSE_MS) {
        return json({ days, dimensions, readAt: new Date(kept.at).toISOString(), reused: true, metrics: kept.data });
      }
      const data = await liveInsights(call.http, call.secret, days, dimensions);
      reused.delete(key);
      reused.set(key, { at: now, data });
      // The oldest first: a Map keeps insertion order.
      while (reused.size > REUSED_MAX) reused.delete(reused.keys().next().value as string);
      return json({ days, dimensions, readAt: new Date(now).toISOString(), metrics: data });
    },
  },
};

export const clarity: NativeService = {
  tools,
  // Never a call: Clarity counts every one against the project's 10 a day. Only the token's shape is checked here, and
  // the first read finds out whether Clarity takes it.
  async account(secret) {
    const claims = claimsOf(tokenOf(secret).trim());
    if (!claims) {
      throw new NativeError(
        "connector.refused",
        "That isn't a Clarity token: copy the whole token from Clarity's Data Export settings.",
      );
    }
    if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now()) {
      throw new NativeError(
        "connector.refused",
        "That Clarity token has expired: make a new one in Clarity's Data Export settings.",
      );
    }
    return null;
  },
};
