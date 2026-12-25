import type { DeviceRegistration } from "./push-payload";

/**
 * When the phone's push registration goes to the servers again (ADR 0152, ADR 0178): each launch used to send it to
 * every server it is signed in to, the same body each time. It goes when something in it changed (the token, the
 * language, the app's id, version or Apple's environment, the servers and the accounts that share it), when asked for
 * (the person turning notifications on), and otherwise once a day, so a server that lost it gets it back.
 */

/** How long a registration every server took stands before it is sent again anyway. */
export const REREGISTER_MS = 24 * 60 * 60 * 1000;

/** Where the last registration every server took is kept on this phone (its key and when, as JSON). */
export const PUSH_REGISTERED = "push-registered";

/** What a registration says, the same text whenever the servers would be sent the same thing. */
export function registrationKey(
  device: Pick<DeviceRegistration, "token" | "platform" | "locale" | "appId" | "sandbox">,
  places: readonly (readonly [place: string, sharedWith: readonly string[]])[],
  /** The app's, said in the request's headers: the server keeps it, and sends a phone the pushes its version knows. */
  version: string | null,
): string {
  const where = [...places].map(([place, shared]) => [place, [...shared].sort()] as const);
  where.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([
    device.token,
    device.platform,
    device.locale,
    device.appId ?? null,
    device.sandbox ?? false,
    version,
    where,
  ]);
}

/** The kept registration, to write once every server took `key`. */
export const keptRegistration = (key: string, at: number): string => JSON.stringify({ key, at });

/** Whether `key` goes to the servers, given what was kept (`keptRegistration`) after the last one they all took. */
export function registrationDue(kept: string | null, key: string, now: number): boolean {
  if (!kept) return true;
  try {
    const last = JSON.parse(kept) as { key?: unknown; at?: unknown };
    if (last.key !== key || typeof last.at !== "number") return true;
    return now - last.at >= REREGISTER_MS || now < last.at;
  } catch {
    return true;
  }
}
