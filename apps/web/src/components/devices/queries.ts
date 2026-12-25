import type {
  BrowserPairingInput,
  ComputerDevice,
  ComputerDeviceInput,
  DeviceAudience,
  DevicesList,
  PersonalBrowser,
  PhoneDevice,
  PhoneDeviceInput,
} from "@agenteschat/client";
import { keys, useApi, useWifiPairState } from "@agenteschat/client";
import { LINK_POLL_MS, linkPhase, linkPolls } from "@agenteschat/client/lib/devices";
import { type CacheEdit, edit, optimistic } from "@agenteschat/client/lib/optimistic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

/**
 * The devices list (`GET /devices`) and what changes it. `devices.changed` refetches it (its key sits under
 * `machines`, which every computer event refreshes); `pollMs` also asks on a timer, while a dialog waits for a
 * phone or a computer to show up.
 */
export const useDevices = (orgId: string, pollMs: number | false | "browsers" = false, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.devices(orgId),
    queryFn: () => api.devices.list(orgId),
    enabled,
    retry: false,
    refetchInterval: pollMs === "browsers" ? (q) => (q.state.data?.browsers?.length ? 25_000 : false) : pollMs,
    meta: { quiet: true },
  });
};

/** `edits`: what the list shows at once, before the server answers (a refusal puts it back). */
function useDevicesMutation<I, O>(
  orgId: string,
  run: (input: I) => Promise<O>,
  edits: (input: I) => CacheEdit[] = () => [],
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    meta: { silent: true },
    ...optimistic(qc, edits),
    // However it went: a read the change cut short is read again too.
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.machines(orgId) }),
  });
}

/** The devices list with a computer, or a phone under its computer, changed (null: taken out). */
const computerEdit = (orgId: string, id: string, change: (c: ComputerDevice) => ComputerDevice | null) =>
  edit<DevicesList>(keys.devices(orgId), (list) => ({
    ...list,
    devices: list.devices.flatMap((c) => {
      if (c.id !== id) return [c];
      const next = change(c);
      return next ? [next] : [];
    }),
  }));
const phoneEdit = (orgId: string, id: string, change: (p: PhoneDevice) => PhoneDevice | null) =>
  edit<DevicesList>(keys.devices(orgId), (list) => ({
    ...list,
    devices: list.devices.map((c) =>
      c.phones.some((p) => p.id === id)
        ? {
            ...c,
            phones: c.phones.flatMap((p) => {
              if (p.id !== id) return [p];
              const next = change(p);
              return next ? [next] : [];
            }),
          }
        : c,
    ),
  }));

export function usePairBrowser(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (input: BrowserPairingInput) => api.devices.pairBrowser(orgId, input),
    gcTime: 0,
    meta: { silent: true },
  });
}
export function useUpdateBrowser(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    ({
      id,
      ...patch
    }: Pick<PersonalBrowser, "id"> & Partial<Pick<PersonalBrowser, "name" | "agentIds" | "machineId">>) =>
      api.devices.updateBrowser(orgId, id, patch),
  );
}
export function useRemoveBrowser(orgId: string) {
  const api = useApi();
  return useDevicesMutation(orgId, (id: string) => api.devices.removeBrowser(orgId, id));
}

export function useUpdateComputer(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    ({ id, ...input }: ComputerDeviceInput & { id: string }) => api.devices.updateComputer(orgId, id, input),
    // Its name, who may use it, whose it is, its limit and its help show at once.
    ({ id, name, description, audience, belongsToWorkspace, maxTasks, spill }) => [
      computerEdit(orgId, id, (c) => ({
        ...c,
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(audience !== undefined ? { audience } : {}),
        ...(belongsToWorkspace !== undefined ? { belongsToWorkspace } : {}),
        ...(maxTasks !== undefined ? { maxTasks } : {}),
        ...(spill ? { spill: { ...c.spill, ...spill } } : {}),
      })),
    ],
  );
}

/** Admins: people's computers may help when the workspace's is full or away (`devicesHelp`), or none may. */
export function useSetDevicesHelp(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    (on: boolean) => api.devices.setHelp(orgId, on),
    (on) => [edit<DevicesList>(keys.devices(orgId), (list) => ({ ...list, devicesHelp: on }))],
  );
}

export function useUpdatePhone(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    ({ id, ...input }: PhoneDeviceInput & { id: string }) => api.devices.updatePhone(orgId, id, input),
    ({ id, name, description, audience }) => [
      phoneEdit(orgId, id, (p) => ({
        ...p,
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(audience !== undefined ? { audience } : {}),
      })),
    ],
  );
}

export function useRemoveComputer(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    (id: string) => api.devices.removeComputer(orgId, id),
    (id) => [computerEdit(orgId, id, () => null)],
  );
}

export function useForgetPhone(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    (id: string) => api.devices.forgetPhone(orgId, id),
    (id) => [phoneEdit(orgId, id, () => null)],
  );
}

export function useStopPhone(orgId: string) {
  const api = useApi();
  return useDevicesMutation(orgId, (id: string) => api.devices.stopPhone(orgId, id));
}

/** Ligar / Desligar a simulator or an emulator: it shows starting, or offline, at once (a refusal puts it back). */
export function usePowerPhone(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    ({ id, on }: { id: string; on: boolean }) => api.devices.powerPhone(orgId, id, on),
    ({ id, on }) => [
      phoneEdit(orgId, id, (p) => ({
        ...p,
        status: on
          ? { kind: "preparing", reason: "booting" }
          : { kind: "offline", lastSeenAt: new Date().toISOString() },
      })),
    ],
  );
}

export function useApproveRequest(orgId: string) {
  const api = useApi();
  return useDevicesMutation(orgId, ({ id, ...input }: { id: string; name?: string; audience?: DeviceAudience }) =>
    api.devices.approveRequest(orgId, id, input),
  );
}

export function useDenyRequest(orgId: string) {
  const api = useApi();
  return useDevicesMutation(
    orgId,
    (id: string) => api.devices.denyRequest(orgId, id),
    (id) => [
      edit<DevicesList>(keys.devices(orgId), (list) => ({
        ...list,
        requests: list.requests.filter((r) => r.id !== id),
      })),
    ],
  );
}

export function useDecideAccess(orgId: string) {
  const api = useApi();
  return useDevicesMutation(orgId, ({ id, decision }: { id: string; decision: "once" | "always" | "no" }) =>
    api.devices.decideAccess(orgId, id, decision),
  );
}

export function useDeviceWait(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: ({ runId, action }: { runId: string; action: "retry" | "stop" }) =>
      api.devices.deviceWait(orgId, runId, action),
    meta: { silent: true },
  });
}

/**
 * A one-line install link, made fresh for each dialog that shows one (never served from the cache). Its key sits
 * outside the workspace's keys: an event or a reconnect refetches those, and a refetch here would make a new line under
 * the person.
 */
export function useConnectLink(orgId: string, kind: "server" | "computer", enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ["device-link", orgId, kind],
    queryFn: () => api.devices.createLink(orgId, kind),
    enabled,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** Where a link stands: asked every 2 s while a computer may still run it or ask to join (and on every devices event). */
export function useLinkState(orgId: string, link: { id: string; expiresAt: string } | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: keys.connectLink(orgId, link?.id ?? ""),
    queryFn: () => api.devices.link(orgId, link?.id ?? ""),
    enabled: Boolean(link),
    retry: false,
    refetchInterval: (q) => (link && linkPolls(linkPhase(q.state.data, link.expiresAt)) ? LINK_POLL_MS : false),
    meta: { quiet: true },
  });
}

/**
 * Pairing a phone with `machineId` over Wi-Fi while `active`. The QR way starts by itself, fresh for each try and
 * never from the cache (a refetch would show a new code under the person); `pairWithCode` starts the six-digit way.
 * Leaving (`active` off: the cable way, a computer gone offline) stops it, and coming back starts afresh.
 */
export function useWifiPairing(orgId: string, machineId: string | null, active: boolean) {
  const api = useApi();
  const [tries, setTries] = useState(0);
  const [way, setWay] = useState<"qr" | "code">("qr");
  const qr = useQuery({
    queryKey: ["wifi-pair", orgId, machineId, tries],
    queryFn: () => api.devices.startWifiPairing(orgId, machineId ?? "", {}),
    enabled: active && machineId !== null && way === "qr",
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { quiet: true },
  });
  const code = useMutation({
    mutationFn: ({ on, ...input }: { on: string; address: string; code: string }) =>
      api.devices.startWifiPairing(orgId, on, input),
    meta: { silent: true },
  });
  const { reset } = code;
  useEffect(() => {
    if (active) return;
    setTries((n) => n + 1);
    reset();
  }, [active, reset]);
  // A code sent to the computer picked before isn't this one's.
  const sent = code.variables?.on === machineId;
  const pairing = useWifiPairState(
    orgId,
    machineId,
    active ? (way === "qr" ? qr.data : sent ? code.data : undefined) : undefined,
  );
  return {
    way,
    pairing,
    starting: way === "qr" ? qr.isFetching : sent && code.isPending,
    error: (way === "qr" ? qr.error : sent ? code.error : null) ?? null,
    pairWithCode: (input: { address: string; code: string }) => {
      if (machineId) code.mutate({ ...input, on: machineId });
    },
    /** A new QR (the code way's form stays, with what was typed). */
    retry: () => setTries((n) => n + 1),
    switchWay: (next: "qr" | "code") => {
      setWay(next);
      code.reset();
      setTries((n) => n + 1);
    },
  };
}
