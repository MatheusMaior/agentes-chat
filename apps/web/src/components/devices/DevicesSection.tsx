import type { ComputerDevice, DeviceJoinRequest, PhoneDevice } from "@agenteschat/client";
import { useComputerSetup } from "@agenteschat/client";
import { setupView } from "@agenteschat/client/lib/computer";
import {
  computerKindText,
  type DeviceFilter,
  type DeviceRow,
  deviceCounts,
  deviceName,
  deviceRows,
  iosOf,
  iphoneOverWifi,
  joinFacts,
  phoneLine,
  powerChoice,
  rowLine,
  shownStatus,
  statusDetail,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { computerShape } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Card,
  ComputerPortrait,
  EmptyState,
  List,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  SearchField,
  Segmented,
  SettingRow,
  SettingRows,
  Switch,
  Tip,
  Toolbar,
} from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentComputersCard } from "@/components/AgentComputer";
import { AgentProxyCard } from "@/components/computer/AgentProxy";
import { HelpLink } from "@/components/HelpLink";
import { ErrorState, LoadingList } from "@/components/Loading";
import { HostComputerCard } from "@/components/Machines";
import { MaintenanceHint } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { SettingsHeadActions } from "@/components/SettingsHead";
import { useComputerEdition, WorkspaceComputerCard } from "@/components/WorkspaceComputer";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { useToast } from "@/lib/toast";
import { BrowserRow } from "./BrowserDevice";
import { ConnectDialog, type ConnectStart } from "./ConnectDialog";
import { JoinRequestDialog, RemoveDeviceDialog, RenameDeviceDialog } from "./dialogs";
import { DevicePortrait, StatusPill, useAccessWords } from "./parts";
import {
  useDenyRequest,
  useDevices,
  useForgetPhone,
  usePowerPhone,
  useRemoveComputer,
  useSetDevicesHelp,
  useStopPhone,
  useUpdateComputer,
  useUpdatePhone,
} from "./queries";

type Target = { kind: "computer"; device: ComputerDevice } | { kind: "phone"; device: PhoneDevice };

/**
 * Settings › Devices: the computers agents work on, each with the phones it reaches nested under it, the computers
 * asking to join on top, and Connect a device. The workspace computer first, with no menu. Every member sees every
 * device; who may use or change one is on its page.
 */
export function DevicesSection({ start }: { start?: ConnectStart | null }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const edition = useComputerEdition(org.id);
  const setup = useComputerSetup(org.id);
  const view = setupView(setup.data, setup.dataUpdatedAt);
  const devices = useDevices(org.id, "browsers");
  const [chosen, setFilter] = useState<DeviceFilter>("all");
  const [query, setQuery] = useState("");
  const [connect, setConnect] = useState<ConnectStart | null>(start ?? null);
  const [joining, setJoining] = useState<DeviceJoinRequest | null>(null);
  const [renaming, setRenaming] = useState<Target | null>(null);
  const [removing, setRemoving] = useState<Target | null>(null);
  const canConnect = can(org, "pair_computers");
  const admin = can(org, "configure");
  const help = useSetDevicesHelp(org.id);
  const toast = useToast();
  const look = useRightHandLook();
  const list = devices.data?.devices ?? [];
  const counts = deviceCounts(list, devices.data?.browsers?.length);
  const filter = chosen === "browsers" && !counts.browsers ? "all" : chosen;
  const rows = deviceRows(list, filter, query, devices.data);
  // Browsers whose computer isn't known: their own list, under a heading, after every computer.
  const split = rows.findIndex((r) => r.kind === "otherBrowsers");
  const lists = split < 0 ? [rows] : [rows.slice(0, split), rows.slice(split + 1)];
  // No device yet: the empty state alone; the search, the tabs and the settings over devices come with one.
  const none = devices.isSuccess && list.length === 0 && counts.browsers === 0;
  const fix = (phone: PhoneDevice, host: ComputerDevice | null) =>
    setConnect({ step: phone.platform === "ios" ? "iphone" : "android", hostId: host?.id ?? null });

  return (
    <>
      {canConnect && (
        <SettingsHeadActions>
          <Button variant="primary" icon="plus" onClick={() => setConnect({ step: "choose" })}>
            {t("devices.connect")}
          </Button>
        </SettingsHeadActions>
      )}
      {/* While the workspace computer is on its way, its setup card says where it is. */}
      {view && view.phase !== "ready" && <WorkspaceComputerCard view={view} />}
      {!none && (
        <Toolbar
          label={t("devices.filter.label")}
          search={
            <SearchField
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery("")}
              clearLabel={t("filters.clearSearch")}
              placeholder={t("devices.search")}
              aria-label={t("devices.searchLabel")}
            />
          }
        >
          <Segmented
            label={t("devices.filter.label")}
            value={filter}
            onValueChange={setFilter}
            options={(["all", "computers", "phones", "browsers"] as const)
              .filter((v) => v !== "browsers" || counts.browsers > 0)
              .map((v) => ({
                value: v,
                label: t(`devices.filter.${v}`),
                count: counts[v],
              }))}
          />
        </Toolbar>
      )}
      {(devices.data?.requests.length ?? 0) > 0 && (
        <List className="dv-list" role="list" aria-label={t("devices.request.list")}>
          {devices.data?.requests.map((r) => (
            <JoinRow key={r.id} request={r} onLetJoin={() => setJoining(r)} />
          ))}
        </List>
      )}
      {devices.isLoading && <LoadingList count={4} trailing />}
      {devices.isError && !devices.data && <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />}
      {devices.isSuccess &&
        (rows.length > 0 ? (
          lists.map((part, i) => {
            const rowsOf = (
              <List
                key="devices"
                className="dv-list"
                data-filter={filter}
                role="list"
                {...(i > 0
                  ? { "aria-labelledby": "dv-other-browsers" }
                  : { "aria-label": t("settings.section.devices") })}
              >
                {part.map((row) =>
                  row.kind === "otherBrowsers" ? null : row.kind === "browser" ? (
                    <BrowserRow
                      key={`browser-${row.browser.id}`}
                      browser={row.browser}
                      list={devices.data}
                      host={row.host}
                      nested={row.nested}
                    />
                  ) : (
                    <DeviceRowView
                      key={`${row.kind}-${row.device.id}`}
                      row={row}
                      onFix={fix}
                      onRename={(target) => setRenaming(target)}
                      onRemove={(target) => setRemoving(target)}
                    />
                  ),
                )}
              </List>
            );
            return i === 0 ? (
              rowsOf
            ) : (
              <section key="others" className="dv-others" aria-labelledby="dv-other-browsers">
                <h3 className="ac-eyebrow" id="dv-other-browsers">
                  {t("devices.browser.others")}
                </h3>
                {rowsOf}
              </section>
            );
          })
        ) : (
          <EmptyState
            size="panel"
            {...(none ? { agent: look } : { icon: query ? ("search" as const) : ("computer" as const) })}
            title={
              query
                ? t("common.noMatch", { q: query.trim() })
                : t(filter === "phones" ? "devices.empty.phonesTitle" : "devices.empty.title")
            }
            // Connect a device is the page header's: the empty state adds only a phone's own way in.
            actions={
              query ? (
                <Button onClick={() => setQuery("")}>{t("filters.clearSearch")}</Button>
              ) : canConnect && filter === "phones" ? (
                <Button onClick={() => setConnect({ step: "android" })}>{t("devices.connectPhone")}</Button>
              ) : undefined
            }
          >
            {t(
              query
                ? "devices.empty.searchText"
                : filter === "phones"
                  ? "devices.empty.phonesText"
                  : "devices.empty.text",
            )}
          </EmptyState>
        ))}
      {/* The workspace's switch over every computer's help: an admin's. */}
      {admin && devices.isSuccess && !none && (
        <Card aria-label={t("devices.helpWorkspace")}>
          <SettingRows>
            <SettingRow id="dv-help" title={t("devices.helpWorkspace")} hint={t("devices.helpWorkspaceHint")}>
              <Switch
                id="dv-help-switch"
                checked={devices.data.devicesHelp !== false}
                onCheckedChange={(on) => help.mutate(on, { onError: (err) => toast.show(errorText(t, err), "error") })}
              />
            </SettingRow>
          </SettingRows>
        </Card>
      )}
      {/* A proxy for every computer's agents (ADR 0262): who configures the workspace sets it. */}
      {admin && devices.isSuccess && !none && <AgentProxyCard machineId={null} computers={list} />}
      {edition === "selfhost" && (
        <>
          <HostComputerCard onlyOff />
          <AgentComputersCard />
        </>
      )}
      <p className="page__note">
        <HelpLink slug="computers">{t("devices.how")}</HelpLink>
      </p>
      <ConnectDialog start={connect} onClose={() => setConnect(null)} />
      <JoinRequestDialog request={joining} onClose={() => setJoining(null)} />
      <DeviceRenameDialog target={renaming} onClose={() => setRenaming(null)} />
      <DeviceRemoveDialog target={removing} onClose={() => setRemoving(null)} />
    </>
  );
}

/** A computer that ran a connect link: its facts, and Let it join or Refuse (for the link's maker and admins). */
function JoinRow({ request: r, onLetJoin }: { request: DeviceJoinRequest; onLetJoin: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const deny = useDenyRequest(org.id);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a grid row of the kit's list (a div), named for screen readers
    <div className="ac-list__row dv-row dv-row--ask" role="listitem">
      <span className="dv-pic">
        <ComputerPortrait kind={computerShape(r)} state="online" />
      </span>
      <span className="dv-row__main">
        <b className="dv-row__name ac-captop">{t("devices.request.title", { name: r.name, org: org.name })}</b>
        <span className="dv-row__kind">{joinFacts(t, r)}</span>
      </span>
      <span className="dv-row__acts ac-acts">
        <Button
          size="sm"
          // The row leaves at once (and this button with it): the call's own promise says how it went.
          onClick={() =>
            void deny.mutateAsync(r.id).then(
              () => toast.show(t("devices.request.denied", { name: r.name })),
              (err: unknown) => toast.show(errorText(t, err), "error"),
            )
          }
        >
          {t("devices.request.deny")}
        </Button>
        <Button size="sm" variant="primary" onClick={onLetJoin}>
          {t("devices.request.letJoin")}
        </Button>
      </span>
    </div>
  );
}

/**
 * One row: portrait, name over what it is and who can use it, the state over its detail, and its menu.
 * A phone under its host is indented and drawn from it.
 */
export function DeviceRowView({
  row,
  onFix,
  onRename,
  onRemove,
  onHostPage = false,
}: {
  row: Extract<DeviceRow, { kind: "computer" | "phone" }>;
  /** On its computer's page: the line doesn't name the computer again. */
  onHostPage?: boolean;
  onFix: (phone: PhoneDevice, host: ComputerDevice | null) => void;
  onRename: (target: Target) => void;
  onRemove: (target: Target) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const stop = useStopPhone(org.id);
  const power = usePowerAction();
  const toast = useToast();
  const navigate = useNavigate();
  const d = row.device;
  const host = row.kind === "phone" ? row.host : null;
  const maintenance = row.kind === "computer" ? (row.device.maintenance ?? null) : null;
  const status = row.kind === "computer" ? shownStatus(row.device) : d.status;
  const detail = statusDetail(t, i18n.language, status, {
    host: host?.name,
    hostOs: host?.os,
    ios: iosOf(d),
    maintenance,
  });
  const target: Target =
    row.kind === "computer" ? { kind: "computer", device: row.device } : { kind: "phone", device: row.device };
  const label = t("devices.menu", { name: d.name });
  const canStop = row.kind === "phone" && d.status.kind === "in_use" && (d.mayManage || d.status.userId === me.user.id);
  const managed = row.kind === "computer" && row.device.machineKind === "managed";
  const powers = row.kind === "phone" ? powerChoice(row.device) : null;
  const access = useAccessWords(d, host);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a grid row of the kit's list (a div), named for screen readers
    <div
      className={
        row.kind === "computer"
          ? "ac-list__row dv-row"
          : row.nested
            ? "ac-list__row dv-row dv-row--phone dv-row--child"
            : "ac-list__row dv-row dv-row--phone"
      }
      role="listitem"
    >
      <DevicePortrait device={d} />
      <span className="dv-row__main">
        {row.kind === "phone" ? (
          <Link
            to="/org/$orgId/settings/devices/phones/$phoneId"
            params={{ orgId: org.id, phoneId: d.id }}
            className="dv-row__name machine-row__name ac-captop"
          >
            {deviceName(t, d)}
          </Link>
        ) : (
          <Link
            to="/org/$orgId/settings/devices/$deviceId"
            params={{ orgId: org.id, deviceId: d.id }}
            className="dv-row__name machine-row__name ac-captop"
          >
            {deviceName(t, d)}
          </Link>
        )}
        <span className="dv-row__kind">
          {row.kind === "computer"
            ? rowLine(computerKindText(t, row.device), access)
            : rowLine(phoneLine(t, row.device, row.nested || onHostPage ? null : host?.name), access)}
        </span>
      </span>
      <span className="dv-row__status">
        {detail && onHostPage && row.kind === "phone" ? (
          <StatusTip
            status={d.status}
            detail={detail}
            onFix={d.status.kind === "needs_you" && d.mayManage ? () => onFix(row.device, host) : undefined}
          />
        ) : (
          <>
            <StatusPill status={status} />
            {detail &&
              (d.status.kind === "needs_you" && row.kind === "phone" && d.mayManage ? (
                <button type="button" className="ac-link dv-row__detail" onClick={() => onFix(row.device, host)}>
                  {detail}
                </button>
              ) : (
                <span className={maintenance ? "dv-row__detail ac-hintline" : "dv-row__detail"}>
                  {detail}
                  {maintenance && <MaintenanceHint maintenance={maintenance} />}
                </span>
              ))}
          </>
        )}
      </span>
      <span className="dv-row__end">
        {!managed && (d.mayManage || canStop || powers) && (
          <MoreMenu label={label}>
            <MenuItem
              icon="settings"
              onSelect={() =>
                void (row.kind === "phone"
                  ? navigate({
                      to: "/org/$orgId/settings/devices/phones/$phoneId",
                      params: { orgId: org.id, phoneId: d.id },
                    })
                  : navigate({
                      to: "/org/$orgId/settings/devices/$deviceId",
                      params: { orgId: org.id, deviceId: d.id },
                    }))
              }
            >
              {t("devices.settings")}
            </MenuItem>
            {powers && (
              <MenuItem
                icon={powers === "start" ? "play" : "power"}
                disabled={power.pending}
                onSelect={() => power.run(d, powers === "start")}
              >
                {t(powers === "start" ? "devices.power.start" : "devices.power.stop")}
              </MenuItem>
            )}
            {d.mayManage && (
              <MenuItem icon="edit" onSelect={() => onRename(target)}>
                {t("devices.rename")}
              </MenuItem>
            )}
            {canStop && (
              <MenuItem
                icon="stop"
                onSelect={() =>
                  stop.mutate(d.id, {
                    onSuccess: () => toast.show(t("devices.stopped", { name: d.name })),
                    onError: (err) => toast.show(errorText(t, err), "error"),
                  })
                }
              >
                {t("devices.stop")}
              </MenuItem>
            )}
            {d.mayManage && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={row.kind === "computer" && row.device.machineKind === "host" ? "block" : "trash"}
                  danger
                  onSelect={() => onRemove(target)}
                >
                  {row.kind === "computer" && row.device.machineKind === "host"
                    ? t("machines.host.stop")
                    : row.kind === "phone" && iphoneOverWifi(row.device)
                      ? t("devices.iphone.wifi.stop")
                      : t(row.kind === "phone" ? "devices.forget" : "devices.remove")}
                </MenuItem>
              </>
            )}
          </MoreMenu>
        )}
      </span>
    </div>
  );
}

/** Ligar or Desligar, with the toast that says how it went: a row's menu and the phone's page. */
export function usePowerAction() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const power = usePowerPhone(org.id);
  const run = (phone: { id: string; name: string }, on: boolean) =>
    power.mutate(
      { id: phone.id, on },
      {
        onSuccess: () => toast.show(t(on ? "devices.power.starting" : "devices.power.stopped", { name: phone.name })),
        onError: (err) => toast.show(errorText(t, err), "error"),
      },
    );
  return { run, pending: power.isPending };
}

/**
 * A phone's state on its computer's page: the pill alone, its detail in its tip ("para Rui desde 22:58"). When the
 * phone needs the viewer, the pill is a button that opens the fix, and the tip's words are the same action as a link.
 */
function StatusTip({ status, detail, onFix }: { status: PhoneDevice["status"]; detail: string; onFix?: () => void }) {
  if (onFix)
    return (
      <Tip
        button
        look="ac-msg__tip"
        tip={
          <button type="button" tabIndex={-1} className="ac-link" onClick={onFix}>
            {detail}
          </button>
        }
      >
        <button type="button" className="dv-status-tip" onClick={onFix}>
          <StatusPill status={status} />
          <span className="ac-visually-hidden">{detail}</span>
        </button>
      </Tip>
    );
  return (
    <Tip look="ac-msg__tip" tip={detail} tabIndex={0} className="dv-status-tip">
      <StatusPill status={status} />
      <span className="ac-visually-hidden">{detail}</span>
    </Tip>
  );
}

/** Rename from a row's menu or a device's page. */
export function DeviceRenameDialog({ target, onClose }: { target: Target | null; onClose: () => void }) {
  const { org } = useOrg();
  const computer = useUpdateComputer(org.id);
  const phone = useUpdatePhone(org.id);
  const save = target?.kind === "phone" ? phone : computer;
  return (
    <RenameDeviceDialog
      open={target !== null}
      name={target?.device.name ?? ""}
      onClose={onClose}
      saving={save.isPending}
      onSave={async (name) => {
        if (!target) return;
        if (target.kind === "phone") await phone.mutateAsync({ id: target.device.id, name });
        else await computer.mutateAsync({ id: target.device.id, name });
      }}
    />
  );
}

/** Remove a computer (or forget a phone) from a row's menu or a device's page; `onRemoved` after it went. */
export function DeviceRemoveDialog({
  target,
  onClose,
  onRemoved,
}: {
  target: Target | null;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const remove = useRemoveComputer(org.id);
  const forget = useForgetPhone(org.id);
  const phone = target?.kind === "phone";
  const wifi = target?.kind === "phone" && iphoneOverWifi(target.device);
  const pending = phone ? forget.isPending : remove.isPending;
  return (
    <RemoveDeviceDialog
      open={target !== null}
      name={target?.device.name ?? ""}
      phone={phone}
      wifi={wifi}
      host={target?.kind === "computer" && target.device.machineKind === "host"}
      onClose={onClose}
      removing={pending}
      onRemove={() => {
        if (!target) return;
        const name = target.device.name;
        const said =
          target.kind === "computer" && target.device.machineKind === "host"
            ? t("machines.host.stopped")
            : t(wifi ? "devices.iphone.wifi.stopped" : phone ? "devices.forgotten" : "devices.removed", { name });
        // Out of the list at once and the dialog closes; a refusal puts it back and says why.
        const gone = phone ? forget.mutateAsync(target.device.id) : remove.mutateAsync(target.device.id);
        void gone.then(
          () => toast.show(said),
          (err: unknown) => toast.show(errorText(t, err), "error"),
        );
        onClose();
        onRemoved?.();
      }}
    />
  );
}

export type { Target as DeviceTarget };
