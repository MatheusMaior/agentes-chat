import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../app";
import {
  type Asked,
  allDone,
  askedIn,
  type Grants,
  MAC_ASKED_PREF,
  type MacPermission,
  readGrants,
  viaSettings,
  withAsked,
} from "../control/permissions";
import { visibleInterval } from "../control/visible-interval";
import { readAppInfo, readPref, usePending, writePref } from "../hooks";
import type { Host } from "../host/types";
import { useToast } from "./Toast";

/** This Mac's permissions now, nothing asked. */
export async function macGrants(host: Host): Promise<Grants> {
  const { version } = await readAppInfo(host);
  return readGrants(host, askedIn(readPref<Asked | null>(MAC_ASKED_PREF, null), version));
}

/** A pairing on a Mac goes on to Prepare this Mac while any permission is left to ask. */
export const needsPrepare = async (host: Host) => host.platform === "mac" && !allDone(await macGrants(host));

export interface MacGrants {
  grants: Grants | null;
  pending: MacPermission | null;
  /** Allow (the system's prompt) the first time, System Settings once it was asked, and always for Full Disk Access. */
  ask: (p: MacPermission) => Promise<void>;
}

/** While one is still off, they are read again this often: the person turns them on in System Settings beside it. */
const LIVE_READ_MS = 3000;

/**
 * The permissions, read again whenever the window comes back to the front (from System Settings) and, while one is
 * still off, every few seconds (live, ADR 0265 §7). `beforeQuit`: just before Screen Recording or Full Disk Access is
 * asked, which may end with macOS quitting the app.
 */
export function useMacGrants(beforeQuit?: () => Promise<void>): MacGrants {
  const { t } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const [grants, setGrants] = useState<Grants | null>(null);
  const [pending, run] = usePending<MacPermission>();
  const refresh = useCallback(
    () =>
      macGrants(host)
        .then(setGrants)
        .catch(() => {}),
    [host],
  );
  useEffect(() => {
    if (host.platform !== "mac") return;
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [host.platform, refresh]);
  const done = grants !== null && allDone(grants);
  useEffect(() => {
    if (done || host.platform !== "mac") return;
    return visibleInterval(refresh, LIVE_READ_MS);
  }, [done, host.platform, refresh]);

  const ask = (p: MacPermission) =>
    run(p, async () => {
      try {
        // Notifications never make macOS quit the app.
        if (p !== "notifications") await beforeQuit?.();
        const { version } = await readAppInfo(host);
        writePref(MAC_ASKED_PREF, withAsked(readPref<Asked | null>(MAC_ASKED_PREF, null), version, p));
        // Screen Recording always through the app's ask: it clears a grant left by an earlier build before the pane.
        if (p === "screen") await host.requestScreenAccess();
        else if (viaSettings(p, grants?.[p] ?? "ask")) await host.openPrivacy(p);
        else await host.requestNotifications();
      } catch {
        toast(t("desktop.common.error"), "alert");
      }
      await refresh();
    });
  return { grants, pending, ask };
}
