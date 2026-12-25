import { useMemo } from "react";
import { appHeaders, useSessionCookie } from "@/lib/auth";
import { type PhotoSource, photoSource } from "@/lib/photo";
import { placeKey } from "@/lib/server";
import { serverOf } from "@/lib/server-choice";

/**
 * A person's photo (`avatarUrl` or `image`) as the avatar loads it, with the session when it is ours. `place`: another
 * server or account the phone is signed in to, whose photo it is; the current one by default.
 */
export function usePersonPhoto(url: string | null | undefined, place?: string): PhotoSource | null {
  const on = place ?? placeKey();
  const cookie = useSessionCookie(on);
  // Stable per URL and session, so the image isn't fetched again on every render. Ours waits for the session's cookie
  // (a launch can draw from the saved copy before it is read): asked for without it, the picture is refused.
  return useMemo(() => {
    const source = photoSource(url, serverOf(on), appHeaders(cookie ?? ""));
    return source?.headers && cookie === undefined ? null : source;
  }, [url, on, cookie]);
}
