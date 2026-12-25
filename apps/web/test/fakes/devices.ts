/**
 * Test fake — bring your own devices. Mirrors the server's `/organizations/{orgId}/devices` routes:
 * - `GET …/devices` → `{ devices, requests }` (what `set()` gave; nothing by default)
 * - `PATCH`/`DELETE …/devices/computers/{id}`, `PATCH`/`DELETE …/devices/phones/{id}`, `POST …/phones/{id}/stop`,
 *   `POST …/phones/{id}/power` `{ on }` (a simulator starting, or offline)
 * - `POST …/devices/connect-links` `{ kind }` → a link with its two one-line commands
 * - `GET …/devices/connect-links/{id}` → where it stands (`setLink()` moves it on: a computer asking, joined…)
 * - `POST …/devices/requests/{id}/approve` `{ name?, audience? }` → `{ machineId }`, `…/deny`
 * - `POST …/devices/access-requests/{id}/decide`, `POST …/runs/{id}/device-wait`
 * - `POST …/computers/{id}/wifi-pairings` → a pairing waiting for the phone (the QR way with Android's QR text);
 *   `GET …/wifi-pairings/{id}` → where it stands (`setPairing()` moves it on), `DELETE` stops it
 * - `GET …/computers/{id}/wifi-iphones` → the iPhones `setWifi()` put on that Mac's Wi-Fi; `PUT …/{serial}` moves one
 *   among the Mac's phones, over Wi-Fi and preparing
 * Every call is recorded through `record`.
 */
import type {
  ApiClient,
  ComputerDevice,
  ConnectLink,
  ConnectLinkState,
  DevicesList,
  Machine,
  PhoneDevice,
  WifiIphone,
  WifiPairing,
  XcodeFixView,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { clone } from "./context";

export interface FakeDevices {
  client: ApiClient["devices"];
  set(list: DevicesList): void;
  /** What the next `GET …/connect-links/{id}` answers. */
  setLink(state: ConnectLinkState): void;
  /** What the next `GET …/wifi-pairings/{id}` answers, over the pairing it started. */
  setPairing(state: Partial<WifiPairing>): void;
  /** The iPhones on `machineId`'s Wi-Fi that trust it, on offer. */
  setWifi(machineId: string, available: WifiIphone[]): void;
  /** What `GET …/xcode-fix` answers next (a start answers `asking`, or `running` for `update`). */
  setXcodeFix(view: XcodeFixView): void;
  list(): DevicesList;
}

/** A connected computer as the devices list shows it, for tests that only paired machines. */
const deviceOf = (m: Machine): ComputerDevice => ({
  id: m.id,
  machineKind: m.kind ?? "connected",
  name: m.name,
  description: "",
  os: m.os,
  arch: m.arch,
  hostname: m.hostname,
  cpus: null,
  memoryGb: null,
  ownerUserId: m.pairedBy?.id ?? null,
  belongsToWorkspace: m.kind === "managed" || m.kind === "host",
  spill: { own: true },
  systemMode: m.mode === "system",
  audience: { mode: "owner", userIds: [], roleIds: [] },
  status: m.online ? { kind: "ready" } : { kind: "offline", lastSeenAt: m.lastSeenAt },
  maxTasks: 1,
  toolchains: {},
  lastSeenAt: m.lastSeenAt,
  mayUse: true,
  mayManage: m.canManage,
  phones: [],
});

/**
 * `machines`: the machines fake's computers, which the list shows until a test `set()`s its own; `removeMachine`
 * takes one of those away there too (this server's own computer stops being used in the workspace).
 */
export function createFakeDevices(
  record: (method: string, ...args: unknown[]) => void,
  now: () => Date,
  machines: () => Machine[] = () => [],
  removeMachine?: (orgId: string, id: string) => Promise<void>,
): FakeDevices {
  let own: DevicesList | null = null;
  const current = (): DevicesList => own ?? { devices: machines().map(deviceOf), requests: [] };
  /** The workspace's switch over every computer's help (`devicesHelp`). */
  let help = true;
  let link: ConnectLinkState = { status: "waiting" };
  let links = 0;
  let pairing: WifiPairing | null = null;
  let pairings = 0;
  const wifi = new Map<string, WifiIphone[]>();
  let xcode: XcodeFixView = { fix: null };
  const computer = (id: string): ComputerDevice => {
    own ??= current();
    const found = own.devices.find((d) => d.id === id);
    if (!found) throw new ApiError(404, "device.not_found", "Not found");
    return found;
  };
  const phone = (id: string): PhoneDevice => {
    own ??= current();
    for (const d of own.devices) {
      const found = d.phones.find((p) => p.id === id);
      if (found) return found;
    }
    throw new ApiError(404, "device.not_found", "Not found");
  };
  const client: ApiClient["devices"] = {
    list: async (orgId) => {
      record("devices.list", orgId);
      return clone({ browsers: [], browserAgents: [], ...current(), devicesHelp: help });
    },
    pairBrowser: async (orgId, input) => {
      record("devices.pairBrowser", orgId, input);
      return {
        id: "browser-pair",
        server: "https://example.com",
        code: "acbp_0123456789abcdef0123456789abcdef",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      };
    },
    updateBrowser: async (orgId, id, input) => {
      record("devices.updateBrowser", orgId, id, input);
      const browser = current().browsers?.find((b) => b.id === id);
      if (!browser) throw new ApiError(404, "device.not_found", "Not found");
      Object.assign(browser, clone(input));
    },
    removeBrowser: async (orgId, id) => {
      record("devices.removeBrowser", orgId, id);
      own ??= current();
      own.browsers = own.browsers?.filter((b) => b.id !== id);
    },
    updateComputer: async (orgId, id, input) => {
      record("devices.updateComputer", orgId, id, input);
      const { spill, shareInternet, internetOnly, ...rest } = input;
      const c = computer(id);
      Object.assign(c, rest, spill ? { spill: { ...c.spill, ...spill } } : {});
      // As the server: on again picks this one, so it is the one in use while the workspace's computer goes out.
      if (shareInternet !== undefined && c.shareInternet) {
        if (shareInternet) for (const d of current().devices) if (d.shareInternet) d.shareInternet.inUse = false;
        c.shareInternet = { ...c.shareInternet, on: shareInternet, inUse: shareInternet };
        if (!shareInternet && c.shareInternet.only !== undefined) c.shareInternet.only = false;
      }
      if (internetOnly !== undefined && c.shareInternet) c.shareInternet.only = internetOnly;
      return clone(c);
    },
    setHelp: async (orgId, on) => {
      record("devices.setHelp", orgId, on);
      help = on;
      return { on };
    },
    removeComputer: async (orgId, id) => {
      record("devices.removeComputer", orgId, id);
      if (!own && removeMachine) return removeMachine(orgId, id);
      const list = current();
      own = { ...list, devices: list.devices.filter((d) => d.id !== id) };
    },
    updatePhone: async (orgId, id, input) => {
      record("devices.updatePhone", orgId, id, input);
      Object.assign(phone(id), input);
      return clone(phone(id));
    },
    forgetPhone: async (orgId, id) => {
      record("devices.forgetPhone", orgId, id);
      own ??= current();
      for (const d of own.devices) d.phones = d.phones.filter((p) => p.id !== id);
    },
    stopPhone: async (orgId, id) => {
      record("devices.stopPhone", orgId, id);
      phone(id).status = { kind: "ready" };
    },
    powerPhone: async (orgId, id, on) => {
      record("devices.powerPhone", orgId, id, on);
      phone(id).status = on
        ? { kind: "preparing", reason: "booting" }
        : { kind: "offline", lastSeenAt: now().toISOString() };
    },
    createLink: async (orgId, kind) => {
      record("devices.createLink", orgId, kind);
      links += 1;
      const code = `7KQ2-M9X${links}`;
      const made: ConnectLink = {
        id: `link-${links}`,
        code,
        expiresAt: new Date(now().getTime() + 10 * 60_000).toISOString(),
        commands: {
          unix: `curl -fsSL https://app.agentes.chat/i/${code} | sh`,
          windows: `irm https://app.agentes.chat/i/${code}/ps | iex`,
        },
      };
      return made;
    },
    link: async (orgId, id) => {
      record("devices.link", orgId, id);
      return clone(link);
    },
    approveRequest: async (orgId, id, input) => {
      record("devices.approveRequest", orgId, id, input);
      const list = current();
      const request = list.requests.find((r) => r.id === id);
      // The computer joins as the server adds it: the maker's, with the name and rule they let it in with.
      const joined: ComputerDevice[] = request
        ? [
            {
              ...deviceOf({
                id: `m-${id}`,
                name: input.name ?? request.name,
                os: request.os,
                arch: request.arch,
                hostname: request.hostname,
                online: true,
                lastSeenAt: now().toISOString(),
                canManage: true,
              } as Machine),
              ...(input.audience ? { audience: input.audience } : {}),
            },
          ]
        : [];
      own = { ...list, devices: [...list.devices, ...joined], requests: list.requests.filter((r) => r.id !== id) };
      link = { ...link, status: "joined", machineId: `m-${id}` };
      return { machineId: `m-${id}` };
    },
    denyRequest: async (orgId, id) => {
      record("devices.denyRequest", orgId, id);
      const list = current();
      own = { ...list, requests: list.requests.filter((r) => r.id !== id) };
      link = { status: "denied" };
    },
    decideAccess: async (orgId, id, decision) => {
      record("devices.decideAccess", orgId, id, decision);
    },
    deviceWait: async (orgId, runId, action) => {
      record("devices.deviceWait", orgId, runId, action);
    },
    startWifiPairing: async (orgId, machineId, input) => {
      record("devices.startWifiPairing", orgId, machineId, input);
      pairings += 1;
      const way = input.code ? "code" : "qr";
      pairing = {
        id: `00000000-0000-4000-8000-00000000000${pairings}`,
        way,
        state: way === "code" ? "pairing" : "waiting",
        ...(way === "qr" ? { qr: `WIFI:T:ADB;S:agentes-Fake${pairings}xxxxx;P:fakepassword;;` } : {}),
        expiresAt: new Date(now().getTime() + 120_000).toISOString(),
      };
      return clone(pairing);
    },
    wifiPairing: async (orgId, machineId, id) => {
      record("devices.wifiPairing", orgId, machineId, id);
      if (!pairing || pairing.id !== id) throw new ApiError(503, "machine.not_found", "No such pairing");
      const { qr: _qr, ...rest } = pairing;
      return clone(rest);
    },
    cancelWifiPairing: async (orgId, machineId, id) => {
      record("devices.cancelWifiPairing", orgId, machineId, id);
    },
    lookForPhones: async (orgId, machineId) => {
      record("devices.lookForPhones", orgId, machineId);
    },
    wifiIphones: async (orgId, machineId) => {
      record("devices.wifiIphones", orgId, machineId);
      return { available: clone(wifi.get(machineId) ?? []) };
    },
    startXcodeFix: async (orgId, machineId, kind) => {
      record("devices.startXcodeFix", orgId, machineId, kind);
      if (!xcode.update) xcode = { fix: { kind, state: kind === "select" ? "asking" : "running", step: 0 } };
      return clone(xcode);
    },
    xcodeFix: async (orgId, machineId) => {
      record("devices.xcodeFix", orgId, machineId);
      return clone(xcode);
    },
    openXcode: async (orgId, machineId) => {
      record("devices.openXcode", orgId, machineId);
      return { opened: true };
    },
    repairIphone: async (orgId, phoneId) => {
      record("devices.repairIphone", orgId, phoneId);
      return { repairing: true };
    },
    cancelXcodeFix: async (orgId, machineId) => {
      record("devices.cancelXcodeFix", orgId, machineId);
      if (xcode.fix) xcode = { fix: { ...xcode.fix, state: "canceled" } };
      return clone(xcode);
    },
    pickIphoneOverWifi: async (orgId, machineId, serial) => {
      record("devices.pickIphoneOverWifi", orgId, machineId, serial);
      const offered = wifi.get(machineId) ?? [];
      const picked = offered.find((p) => p.serial === serial);
      if (!picked) throw new ApiError(503, "machine.phone_missing", "That iPhone isn't on this Mac's Wi-Fi now.");
      wifi.set(
        machineId,
        offered.filter((p) => p !== picked),
      );
      const mac = computer(machineId);
      mac.phones.push({
        id: `p-wifi-${serial}`,
        platform: "ios",
        phoneKind: "device",
        name: picked.name ?? picked.model,
        description: "",
        model: picked.model,
        osVersion: picked.osVersion,
        hostMachineId: machineId,
        transport: "wifi",
        status: { kind: "preparing", reason: "helper_missing" },
        ownerUserId: mac.ownerUserId,
        audience: null,
        mayUse: true,
        mayManage: mac.mayManage,
        lastSeenAt: now().toISOString(),
      });
      return { available: clone(wifi.get(machineId) ?? []) };
    },
  };
  return {
    client,
    set: (next) => {
      own = clone(next);
    },
    setLink: (state) => {
      link = clone(state);
    },
    setPairing: (state) => {
      if (pairing) pairing = { ...pairing, ...clone(state) };
    },
    setWifi: (machineId, available) => {
      wifi.set(machineId, clone(available));
    },
    setXcodeFix: (view) => {
      xcode = clone(view);
    },
    list: () => clone(current()),
  };
}
