/** The browser extension speaks only these actions. It never receives script, a selector or a machine command. */
export const DEVICE_ACTIONS = [
  "tabs",
  "open",
  "focus",
  "navigate",
  "read",
  "scroll",
  "click",
  "fill",
  "select",
  "press",
  "screenshot",
  "close",
] as const;
export const DEVICE_KEYS = [
  "Enter",
  "Escape",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
] as const;
export const DEVICE_LIMITS = { text: 24_000, input: 4_000, url: 2048, image: 1_500_000, name: 60, tabs: 20 };
export type BrowserAction = (typeof DEVICE_ACTIONS)[number];
/** An agent may flag a consequence it understands from the task. It cannot waive checks in the browser. */
export const BROWSER_RISKS = ["payment", "access", "destruction", "disclosure"] as const;
export type BrowserRisk = (typeof BROWSER_RISKS)[number];
export type BrowserCommand = BrowserStep & { risk?: BrowserRisk };
type BrowserStep =
  | { action: "tabs" }
  | { action: "open"; url: string }
  | { action: "navigate"; tab: string; url: string }
  | { action: "focus" | "read" | "screenshot" | "close"; tab: string }
  | { action: "click"; tab: string; ref: string }
  | { action: "fill" | "select"; tab: string; ref: string; text: string }
  | { action: "press"; tab: string; ref: string; key: (typeof DEVICE_KEYS)[number] }
  | { action: "scroll"; tab: string; pixels: number };

export interface BrowserOffer {
  id: string;
  agentId: string;
  agentName: string;
  expiresAt: number;
  domains: string[] | null;
  command: BrowserCommand;
}

export interface BrowserAnswer {
  ok: boolean;
  text: string;
  /** Only the answer to a screenshot. A JPEG, base64, without a data URL header. */
  image?: string;
}

export interface BrowserAgent {
  id: string;
  name: string;
  appearance?: { color: string; eyes: string; accessory: string };
}

export interface PairedBrowser {
  id: string;
  name: string;
  workspace: string;
  orgId: string;
  agents: BrowserAgent[];
  /**
   * Its owner made its code in the desktop app: they are signed in there and maybe not on the web, so the extension
   * opens that app. Absent otherwise, and from a server older than this.
   */
  desktopApp?: boolean;
}

export const BROWSER_DEVICE_PATH = "/api/browser-devices";

/** No credentials embedded in URLs. Check again at the document, including after every redirect. */
export function browserSite(value: string, domains: readonly string[] | null = null): URL | null {
  if (value.length > DEVICE_LIMITS.url || !/^https?:\/\//i.test(value) || /[\r\n\t\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // A literal or percent-encoded star must never turn a site into a wildcard extension permission.
  if (url.username || url.password || url.hostname.includes("*") || !["http:", "https:"].includes(url.protocol))
    return null;
  const host = url.hostname.toLowerCase();
  if (
    domains &&
    !domains.some((d) => (d.startsWith("*.") ? host === d.slice(2) || host.endsWith(d.slice(1)) : host === d))
  )
    return null;
  return url;
}

const handle = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9_-]{1,64}$/i.test(v);
const keyOf = (v: unknown): v is (typeof DEVICE_KEYS)[number] => DEVICE_KEYS.some((k) => k === v);

/** Narrow arguments on both sides of the link. Extra fields never become extension API options. */
export function browserCommand(input: unknown): BrowserCommand | null {
  const step = browserStep(input);
  if (!step || !input || typeof input !== "object" || !("risk" in input) || input.risk === undefined) return step;
  const risk = BROWSER_RISKS.find((value) => value === input.risk);
  return risk ? { ...step, risk } : null;
}

function browserStep(input: unknown): BrowserStep | null {
  if (!input || typeof input !== "object") return null;
  const { action, tab, url, ref, text, key, pixels } = input as Record<string, unknown>;
  if (action === "tabs") return { action };
  if (action === "open") return typeof url === "string" && browserSite(url) ? { action, url } : null;
  if (!handle(tab)) return null;
  switch (action) {
    case "read":
    case "focus":
    case "screenshot":
    case "close":
      return { action, tab };
    case "navigate":
      return typeof url === "string" && browserSite(url) ? { action, tab, url } : null;
    case "scroll":
      return typeof pixels === "number" && Number.isInteger(pixels) && Math.abs(pixels) <= 4000
        ? { action, tab, pixels }
        : null;
    case "click":
      return handle(ref) ? { action, tab, ref } : null;
    case "press":
      return handle(ref) && keyOf(key) ? { action, tab, ref, key } : null;
    case "fill":
    case "select":
      return handle(ref) && typeof text === "string" && text.length <= DEVICE_LIMITS.input
        ? { action, tab, ref, text }
        : null;
    default:
      return null;
  }
}
