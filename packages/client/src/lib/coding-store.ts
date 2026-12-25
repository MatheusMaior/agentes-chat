import {
  type CodingAppId,
  codingAppIds,
  codingApps,
  type DirectCodingAppId,
  isDirectCodingApp,
  isPairedCodingApp,
  type PairedCodingAppId,
} from "@agenteschat/providers/coding";
import type { TFunction } from "i18next";
import type { ComputerDevice, CustomServer } from "../api/types";
import type { StoreSearchDoc } from "./store-search";

const store = {
  t3: { description: "coding.storeT3", list: "coding.storeCanT3", iconUrl: "/connectors/t3.svg", servers: t3Servers },
  orca: {
    description: "coding.storeOrca",
    list: "coding.storeCanOrca",
    iconUrl: "/connectors/orca.svg",
  },
  maestri: { description: "coding.storeMaestri", list: "coding.storeCanMaestri", iconUrl: "/brands/maestri.png" },
} as const;

export const codingStoreBrand = (provider: CodingAppId): { iconUrl: string; brandColor: null } => ({
  iconUrl: store[provider].iconUrl,
  brandColor: null,
});

/** Store keys are separate from connector ids. The same app can have several connections or computers. */
export const codingStoreApps = codingAppIds.map((provider) => ({
  ...codingApps[provider],
  ...codingStoreBrand(provider),
  id: `coding:${provider}`,
  provider,
  category: "dev" as const,
  description: store[provider].description,
}));
export type CodingStoreApp = (typeof codingStoreApps)[number];
export const codingStoreApp = (id: string) => codingStoreApps.find((app) => app.id === id);

/** The same facts and capabilities in the store on web and mobile. */
export function codingStoreDetails(t: TFunction, app: CodingStoreApp) {
  const lines = [t(store[app.provider].list), t("coding.storeCanCode"), t("coding.storeCanFollow")];
  return {
    how: t(app.target === "computer" ? "coding.storeViaComputer" : "coding.storeViaMcp"),
    who: t("coding.storeWho"),
    can: lines.map((text) => ({ text, asks: false })),
    after: t("coding.storeAfter"),
  };
}

export function codingStoreSearch(t: TFunction, app: CodingStoreApp): StoreSearchDoc {
  return {
    name: app.label,
    aliases: [app.provider, ...("aliases" in app ? app.aliases : []), "coding", t("coding.section")],
    category: t("connectors.category.dev"),
    description: t(app.description),
    words: codingStoreDetails(t, app).can.map(({ text }) => text),
  };
}

/** Match the team's existing MCP accounts by their advertised tool, even after a rename.
 * Discovery grants no access. The engine checks all grants when an agent uses the account. */
export function isT3Server(server: CustomServer): boolean {
  return !server.ownerUserId && server.tools.some((tool) => tool.name === "t3_thread_launch");
}
export function t3Servers(servers: readonly CustomServer[]) {
  return servers.filter(isT3Server);
}

/** On Linux, `orca` alone is the screen reader. Pairing a computer alone doesn't connect the IDE. */
function installedDevices(provider: DirectCodingAppId, devices: readonly ComputerDevice[]) {
  const names = codingApps[provider].toolchains;
  return devices.filter((device) => {
    if (!device.mayUse || !device.commandsAllowed) return false;
    if (device.os === "darwin") return Boolean(device.toolchains[names.darwin]);
    return device.os === "linux" && Boolean(device.toolchains[names.linux]);
  });
}

export const orcaDevices = (devices: readonly ComputerDevice[]) => installedDevices("orca", devices);

/**
 * What a connected computer still needs before agents work in Orca on it, one thing at a time: to be on, its commands
 * allowed, or Orca itself found there.
 */
export type OrcaNeed = "online" | "commands" | "app";
export interface OrcaSetup {
  /** The person's own computers that can run Orca (a Mac or Linux), and `here`, the one the app runs on. */
  waiting: { device: ComputerDevice; need: OrcaNeed }[];
  ready: ComputerDevice[];
}

/** Connecting a computer is only the first step: where each connected one stands, so the setup never ends there. */
export function orcaSetup(
  devices: readonly ComputerDevice[],
  userId: string | undefined,
  here?: string | null,
): OrcaSetup {
  const able = devices.filter(
    (d) =>
      d.machineKind === "connected" &&
      d.mayUse &&
      (d.os === "darwin" || d.os === "linux") &&
      ((!!userId && d.ownerUserId === userId) || d.id === here),
  );
  const ready = orcaDevices(able);
  const waiting = able
    .filter((d) => !ready.includes(d))
    .map((device) => ({
      device,
      need: (device.status.kind === "offline" ? "online" : device.commandsAllowed ? "app" : "commands") as OrcaNeed,
    }))
    // The computer the person is on comes first.
    .sort((a, b) => Number(b.device.id === here) - Number(a.device.id === here));
  return { waiting, ready };
}

/** The line that says what a computer still needs for Orca. */
export const orcaNeedText = (t: TFunction, { device, need }: OrcaSetup["waiting"][number]) =>
  need === "app"
    ? t(device.os === "darwin" ? "coding.orcaNeed.appMac" : "coding.orcaNeed.appLinux")
    : t(`coding.orcaNeed.${need}`);

/** Where a person gets Orca. */
export const ORCA_SITE = "https://orca.dev";

export type CodingTile = CodingStoreApp & {
  connected: boolean;
  targets: { id: string; name: string; reconnect?: boolean }[];
};

/** A pairing ID opens its own management screen. Only direct apps supply computer IDs. */
export function computerAppOpeners(
  computer: (id: string) => void,
  pairings: Record<PairedCodingAppId, (id: string) => void>,
) {
  return (provider: CodingAppId, id: string) => {
    if (isPairedCodingApp(provider)) pairings[provider](id);
    else if (isDirectCodingApp(provider)) computer(id);
  };
}

/** Use the same account, installation and pairing discovery rules on web and phone. */
export function codingTiles(input: {
  team: boolean;
  pair: boolean;
  servers: readonly CustomServer[];
  devices: readonly ComputerDevice[];
  pairings?: Partial<Record<PairedCodingAppId, readonly { id: string; label: string }[]>>;
}): CodingTile[] {
  const tiles: CodingTile[] = [];
  for (const app of codingStoreApps) {
    const { provider } = app;
    let targets: CodingTile["targets"];
    if (isPairedCodingApp(provider)) {
      if (!input.pair) continue;
      targets = (input.pairings?.[provider] ?? []).map(({ id, label }) => ({ id, name: label }));
    } else if (isDirectCodingApp(provider)) {
      targets = installedDevices(provider, input.devices).map(({ id, name }) => ({ id, name }));
      if (!input.pair && !targets.length) continue;
    } else {
      if (!input.team) continue;
      targets = store[provider].servers(input.servers).map((s) => ({
        id: s.id,
        name: s.label,
        reconnect: s.status === "needs_reconnect",
      }));
    }
    tiles.push({ ...app, targets, connected: targets.some((t) => !t.reconnect) });
  }
  return tiles;
}
