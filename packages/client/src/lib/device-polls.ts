// Apart from `devices.ts`: the queries need only this, and the web app loads whatever they need as it opens.
import type { WifiPairing } from "../api/types";

/** How often an open phone guide asks its computer to look for a phone with no driver (it looks for a minute after). */
export const PHONE_LOOK_MS = 20_000;

/** How often a Wi-Fi pairing is asked where it stands while it runs. */
export const WIFI_PAIR_POLL_MS = 1500;
/** How often a Mac's iPhones on its Wi-Fi are asked while its page or the iPhone guide is open. */
export const WIFI_IPHONES_POLL_MS = 5000;

/** The computer still looks for the phone, pairs or connects it. */
export const wifiPairLive = (p: Pick<WifiPairing, "state"> | undefined) =>
  p?.state === "waiting" || p?.state === "pairing" || p?.state === "connecting";

/** How often the iPhone guide asks where a fix of the Mac's Xcode stands while it runs. */
export const XCODE_FIX_POLL_MS = 1500;

/** A fix of the Mac's Xcode still under way: the password window open, or its commands running. */
export const xcodeFixLive = (fix: { state: string } | null | undefined) =>
  fix?.state === "asking" || fix?.state === "running";
