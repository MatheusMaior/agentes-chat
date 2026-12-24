/**
 * The address of a meeting held elsewhere, as a person pastes it. Compared as a parsed host and a known path, never as
 * text: `meet.google.com.example.com` isn't Google's, and Google's own `/linkredirect` leads anywhere.
 */

export type MeetingLink = {
  platform: "meet" | "teams" | "zoom";
  url: string;
  /** The same for every address of one meeting (its passcode and tracking parts left out). */
  key: string;
};

const LINK_MAX = 2000;

/** Something asked in a meeting that one yes does: past this length nobody weighs it at a glance, and who decides writes what to do. */
export const meetingAskTakesYes = (text: string) => text.length <= 200;

/** `/lookup/` addresses are left out: a second name for a meeting, which nothing here could tell is the same one. */
const MEET = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i;
const TEAMS = /^\/(?:l\/meetup-join|meet)\/[^/]+/i;
const TEAMS_HOSTS = new Set(["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"]);
const ZOOM = /^\/(?:j|w|s|my|wc)\/[^/]+/i;

function platformOf(host: string): MeetingLink["platform"] | null {
  if (host === "meet.google.com") return "meet";
  if (TEAMS_HOSTS.has(host)) return "teams";
  return host === "zoom.us" || host.endsWith(".zoom.us") ? "zoom" : null;
}

const PATHS = { meet: MEET, teams: TEAMS, zoom: ZOOM };

/** The meeting an address opens; null for anything that isn't a Google Meet, Teams or Zoom meeting. Always over https. */
export function meetingLink(raw: string): MeetingLink | null {
  const text = raw.trim();
  if (!text || text.length > LINK_MAX) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  url.protocol = "https:";
  const platform = platformOf(url.hostname);
  if (!platform || !PATHS[platform].test(url.pathname)) return null;
  // Teams' own links come both with and without `%3a` for `:`.
  const path = url.pathname.replace(/%3a/gi, ":").replace(/%40/g, "@").replace(/\/$/, "").toLowerCase();
  // Zoom opens one meeting by its number on every path and subdomain; a personal room only has its name.
  const id = platform === "zoom" ? (/\d{9,11}/.exec(path)?.[0] ?? path) : path;
  return { platform, url: url.href, key: `${platform}:${id}` };
}

/** The meetings whose links a text holds, those on its quoted (`>`) lines left out: they are someone else's words. */
export function meetingLinksIn(text: string): MeetingLink[] {
  const own = text.replace(/^[^\S\r\n\u2028\u2029]*>.*$/gm, "");
  const words = own.match(/[^\s<>()[\]"'`]+/g) ?? [];
  return words.flatMap((word) => {
    // Not a pattern: one anchored at the end takes quadratic time on a long run of marks, and strangers write these.
    let end = word.length;
    while (end && ".,;:!?*_".includes(word[end - 1] as string)) end--;
    return meetingLink(word.slice(0, end).replace(/^[*_]+/, "")) ?? [];
  });
}

/** An event's place holds a meeting's link, and Teams' own run past 250 characters. */
export const LOCATION_MAX = 1000;

/** The Google Meet or Teams meeting a calendar event is held in, read from its place; null: it is held in neither. */
export function eventMeeting(location: string | null | undefined) {
  for (const { platform, ...link } of meetingLinksIn(location ?? ""))
    if (platform !== "zoom") return { platform, ...link };
  return null;
}
