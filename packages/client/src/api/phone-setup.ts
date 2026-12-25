import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  PHONE_LOOK_MS,
  WIFI_IPHONES_POLL_MS,
  WIFI_PAIR_POLL_MS,
  wifiPairLive,
  XCODE_FIX_POLL_MS,
  xcodeFixLive,
} from "../lib/device-polls";
import { useApi } from "./context";
import { keys } from "./keys";
import type { WifiPairing } from "./types";

/**
 * While a phone guide waits for a phone on `machineId` (`on`), asks that computer now and every 20 s to also look for
 * a plugged phone it has no driver for: adb never lists one, and the computer looks only while asked.
 */
export function useLookForPhones(orgId: string, machineId: string | null, on: boolean) {
  const api = useApi();
  useEffect(() => {
    if (!on || !machineId) return;
    const look = () => void api.devices.lookForPhones(orgId, machineId).catch(() => undefined);
    look();
    const id = setInterval(look, PHONE_LOOK_MS);
    return () => clearInterval(id);
  }, [api, orgId, machineId, on]);
}

/**
 * The iPhones `machineId` (a Mac) offers over Wi-Fi, asked while `on` (its page or the iPhone guide is open, for who
 * may manage it): one is picked with `pick`, and the devices refetch so it shows up among the Mac's phones.
 */
export function useWifiIphones(orgId: string, machineId: string | null, on: boolean) {
  const api = useApi();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: keys.wifiIphones(orgId, machineId ?? ""),
    queryFn: () => api.devices.wifiIphones(orgId, machineId ?? ""),
    enabled: on && machineId !== null,
    retry: false,
    refetchInterval: WIFI_IPHONES_POLL_MS,
    meta: { quiet: true },
  });
  const pick = useMutation({
    mutationFn: (serial: string) => api.devices.pickIphoneOverWifi(orgId, machineId ?? "", serial),
    meta: { silent: true },
    onSuccess: (data) => {
      qc.setQueryData(keys.wifiIphones(orgId, machineId ?? ""), data);
      void qc.invalidateQueries({ queryKey: keys.devices(orgId) });
    },
  });
  return { available: on ? (list.data?.available ?? []) : [], pick };
}

/**
 * The iPhone guide's Developer Mode step asks its Mac: `look` reads the iPhone again now (the devices refetch once it
 * answered), `openXcode` opens Xcode there, which shows the switch on a plugged iPhone that hides it.
 */
export function useIphoneDevMode(orgId: string, machineId: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const look = useMutation({
    mutationFn: () => api.devices.lookForPhones(orgId, machineId ?? ""),
    meta: { silent: true },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.devices(orgId) }),
  });
  const openXcode = useMutation({
    mutationFn: () => api.devices.openXcode(orgId, machineId ?? ""),
    meta: { silent: true },
  });
  return { look, openXcode };
}

/** The iPhone guide's Repair: its Mac stops the iPhone's test helper, builds it again and checks it (devices refetch). */
export function useIphoneRepair(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (phoneId: string) => api.devices.repairIphone(orgId, phoneId),
    meta: { silent: true },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.devices(orgId) }),
  });
}

/**
 * A Mac fixing its own Xcode for the iPhone guide (`on`: the guide shows the Xcode step to who may manage the Mac):
 * where the last fix stands, asked every 1.5 s while macOS's password window is open or the commands run. Once done,
 * the devices refetch: the Mac has already looked at Xcode again.
 */
export function useXcodeFix(orgId: string, machineId: string | null, on: boolean) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.xcodeFix(orgId, machineId ?? "");
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.devices.xcodeFix(orgId, machineId ?? ""),
    enabled: on && machineId !== null,
    retry: false,
    refetchInterval: (q) => (xcodeFixLive(q.state.data?.fix) ? XCODE_FIX_POLL_MS : false),
    meta: { quiet: true },
  });
  const done = state.data?.fix?.state === "done";
  useEffect(() => {
    if (done) void qc.invalidateQueries({ queryKey: keys.devices(orgId) });
  }, [done, qc, orgId]);
  const start = useMutation({
    mutationFn: (kind: "select" | "update") => api.devices.startXcodeFix(orgId, machineId ?? "", kind),
    meta: { silent: true },
    onSuccess: (data) => qc.setQueryData(key, data),
  });
  const cancel = useMutation({
    mutationFn: () => api.devices.cancelXcodeFix(orgId, machineId ?? ""),
    meta: { silent: true },
    onSuccess: (data) => qc.setQueryData(key, data),
  });
  return { view: on ? state.data : undefined, start, cancel };
}

/**
 * Where a Wi-Fi pairing that `started` stands (bring your own devices), asked every 1.5 s while the computer looks
 * for the phone, pairs or connects it. Another try, another computer or leaving the screen stops it on the computer.
 * The QR comes only with the start, so it is kept from there.
 */
export function useWifiPairState(orgId: string, machineId: string | null, started: WifiPairing | undefined) {
  const api = useApi();
  const id = started && wifiPairLive(started) ? started.id : null;
  const state = useQuery({
    queryKey: ["wifi-pair-state", orgId, machineId, id],
    queryFn: () => api.devices.wifiPairing(orgId, machineId ?? "", id ?? ""),
    enabled: id !== null && machineId !== null,
    gcTime: 0,
    retry: false,
    refetchInterval: (q) => (wifiPairLive(q.state.data ?? started) ? WIFI_PAIR_POLL_MS : false),
    meta: { quiet: true },
  });
  useEffect(() => {
    if (!id || !machineId) return;
    return () => void api.devices.cancelWifiPairing(orgId, machineId, id).catch(() => undefined);
  }, [api, orgId, machineId, id]);
  return started && state.data ? { ...state.data, qr: started.qr } : started;
}
