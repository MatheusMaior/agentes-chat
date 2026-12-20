/**
 * The Overview's "Always ready" (ADR 0265 §7): this computer's essentials, one row each with what it is, a line, and
 * at the end "On" or its one fix. What needs the person comes first. The three macOS permissions are
 * one row ("macOS permissions"): on when all are, else the ones still off and the fix for the first. Asking for Screen
 * Recording or Full Disk Access keeps Settings to open again when macOS reopens the app. Optional choices and enabled settings
 * have their own lists. Pending actions and progress always stay in view.
 */
import { Disclosure, Icon, type IconName, PixelSpinner, SettingRow } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import type { Essential, EssentialId, EssentialState } from "../../control/essentials";
import type { ReachWay } from "../../control/local-server";
import { MAC_PERMISSIONS } from "../../control/permissions";
import type { ServerKind } from "../../control/server";
import { useLocalServer } from "../../hooks";
import type { Essentials } from "../../ui/essentials";
import { ServerTile } from "../../ui/here";
import { useMacGrants } from "../../ui/permissions";
import { hintFor, SettingsSummary } from "../../ui/settings";
import { listNames } from "../../ui/time";
import { essentialLine, FixButton, type FixContext, ReachRows, useReach } from "./fixes";

/** The permissions' one row stands in for its three essentials. */
type RowId = Exclude<EssentialId, "notifications" | "screen" | "disk"> | "permissions";

export const ESSENTIAL_TITLE: Record<RowId, string> = {
  permissions: "desktop.settings.essentials.permissions",
  launchAtLogin: "desktop.settings.essentials.launchAtLogin",
  reach: "desktop.settings.essentials.reach",
  backup: "desktop.settings.essentials.backup",
  autoUpdate: "desktop.settings.essentials.autoUpdate",
  awake: "desktop.settings.essentials.awake",
  powerRestart: "desktop.settings.essentials.powerRestart",
  autoLogin: "desktop.server.keepAutoLogin",
};

/** A row's lead: its glyph on a soft tile, about as tall as the row's title line (settings.css, ADR 0265 §6). */
export function Lead({ icon }: { icon: IconName }) {
  return (
    <span className="dk-logo dk-logo--soft">
      <Icon name={icon} size={20} />
    </span>
  );
}

/** Reach's lead by the way people get here (ADR 0265 §4): Tailscale's own mark, or a link for the person's address. */
export function ReachLead({ way }: { way: ReachWay | null }) {
  return way?.kind === "address" ? <Lead icon="link" /> : <ServerTile kind="tailnet" small />;
}

const SERVER_ICON: Record<Exclude<ServerKind, "tailnet">, IconName> = {
  cloud: "cloud",
  here: "computer",
  own: "globe",
};

/** A server's lead by where it runs: Tailscale's mark on the person's network, else its glyph like every row's. */
export function ServerLead({ kind }: { kind: ServerKind }) {
  return kind === "tailnet" ? <ServerTile kind="tailnet" small /> : <Lead icon={SERVER_ICON[kind]} />;
}

/** A check with a state in words. */
export function OnText({ children }: { children: string }) {
  return (
    <span className="dk-sx__on">
      <Icon name="check" size={16} />
      {children}
    </span>
  );
}

interface Row {
  id: RowId;
  state: EssentialState;
  /** The essential that carries the fix (for the permissions, the first one still off). */
  essential: Essential;
  optional: boolean;
}

/** The rows to show, what needs the person first, then what is optional and off, then the rest in their order. */
export function essentialRows(list: readonly Essential[]): Row[] {
  const perms = list.filter((e) => (MAC_PERMISSIONS as readonly string[]).includes(e.id) && e.state !== "na");
  const rows: Row[] = [];
  for (const e of list) {
    if (e.state === "na") continue;
    if ((MAC_PERMISSIONS as readonly string[]).includes(e.id)) {
      if (e !== perms[0]) continue;
      const off = perms.find((p) => p.state === "off");
      const state: EssentialState = off ? "off" : perms.some((p) => p.state === "checking") ? "checking" : "on";
      rows.push({ id: "permissions", state, essential: off ?? e, optional: false });
      continue;
    }
    rows.push({ id: e.id as RowId, state: e.state, essential: e, optional: e.optional === true });
  }
  const rank = (r: Row) => (r.state === "off" ? (r.optional ? 1 : 0) : 2);
  const ranked = rows.map((r, i) => ({ r, i }));
  ranked.sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i);
  return ranked.map(({ r }) => r);
}

/** `chooseReach`: where turning reach on chooses how people get here (the server here's reach row). */
export function AlwaysOn({ essentials, chooseReach }: { essentials: Essentials; chooseReach?: () => void }) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const local = useLocalServer();
  const reach = useReach();
  const mac = host.platform === "mac";
  // Opened again by macOS after Screen Recording or Full Disk Access: says it took effect, once.
  const [resumed, setResumed] = useState(false);
  useEffect(() => {
    if (!mac) return;
    host
      .setupState()
      .then((s) => {
        if (s?.step !== "prefs" || !s.resumed) return;
        setResumed(true);
        return host.setSetupState(null);
      })
      .catch(() => {});
  }, [host, mac]);
  const grants = useMacGrants(() => host.setSetupState({ step: "prefs" }).catch(() => {}));
  const ctx: FixContext = { local, reach, mac: mac ? grants : null, reread: essentials.reread, chooseReach };
  const rows = essentialRows(essentials.list);
  if (rows.length === 0) return null;
  // One filled button on the screen: the fix of the first row that needs the person; the others are bordered.
  const first = rows.find((r) => r.state === "off" && !r.optional && r.essential.fix)?.id;
  const permsOff = MAC_PERMISSIONS.filter((p) => essentials.list.find((e) => e.id === p)?.state === "off");
  const offNames = listNames(
    permsOff.map((p) => t(`desktop.prepare.${p}`)),
    i18n.language,
  );
  const reopen = mac && (grants.grants?.screen === "off" || grants.grants?.disk === "off");
  const reachUnder = reach.reaching || reach.problem;
  const shown: Row[] = [];
  const active: Row[] = [];
  const optionalRows: Row[] = [];
  for (const row of rows) {
    const message = (row.id === "permissions" && (reopen || resumed)) || (row.id === "reach" && reachUnder);
    if (rows.length === 1 || message || row.state === "checking") shown.push(row);
    else if (row.state === "on") active.push(row);
    else if (row.optional) optionalRows.push(row);
    else shown.push(row);
  }

  const renderRow = ({ id, state, essential, optional }: Row) => {
    const off = state === "off";
    const line =
      id !== "permissions"
        ? essentialLine(t, essential, local)
        : off
          ? t("desktop.settings.essentials.permissionsOff", { names: offNames })
          : null;
    return (
      <SettingRow
        key={id}
        nested={rows.length > 1 && (state === "on" || optional)}
        fit={off}
        lead={id === "reach" ? <ReachLead way={local.reach ? local.way : null} /> : undefined}
        title={<span data-focus={`essential-${id}`}>{t(ESSENTIAL_TITLE[id])}</span>}
        hint={
          optional &&
          off &&
          (id === "autoLogin" || id === "powerRestart") &&
          hintFor(
            t,
            t(ESSENTIAL_TITLE[id]),
            t(id === "autoLogin" ? "desktop.server.keepAutoLoginText" : "desktop.server.keepPowerText"),
          )
        }
        status={line}
        under={
          id === "permissions" && (reopen || resumed) ? (
            <span className="dk-help" aria-live="polite">
              {reopen ? t("desktop.prepare.reopen") : t("desktop.prepare.tookEffect")}
            </span>
          ) : id === "reach" && reachUnder ? (
            <ReachRows control={reach} port={local.port} />
          ) : undefined
        }
      >
        {state === "checking" ? (
          <PixelSpinner size={14} />
        ) : off && essential.fix ? (
          <FixButton fix={essential.fix} ctx={ctx} primary={id === first} />
        ) : state === "on" ? (
          <OnText>
            {id === "permissions" ? t("desktop.settings.essentials.allOn") : t("desktop.settings.essentials.on")}
          </OnText>
        ) : undefined}
      </SettingRow>
    );
  };

  return (
    <>
      {shown.map(renderRow)}
      {optionalRows.length > 0 && (
        <Disclosure
          summary={
            <SettingsSummary
              icon="settings"
              label={t("desktop.settings.essentials.optional")}
              count={optionalRows.length}
            />
          }
        >
          {optionalRows.map(renderRow)}
        </Disclosure>
      )}
      {active.length > 0 && (
        <Disclosure
          summary={
            <SettingsSummary icon="check" label={t("desktop.settings.essentials.active")} count={active.length} />
          }
        >
          {active.map(renderRow)}
        </Disclosure>
      )}
      {reach.dialog}
    </>
  );
}
