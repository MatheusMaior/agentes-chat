import type { ComputerDevice, DevicesList, PhoneDevice } from "@agenteschat/client";
import { useComputerSetup, useMachines } from "@agenteschat/client";
import { computerName, setupPending, setupView } from "@agenteschat/client/lib/computer";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import {
  accessText,
  browserAccess,
  browserLine,
  browserName,
  browserStatus,
  computerKindText,
  type DeviceRow,
  deviceRows,
  phoneLine,
  rowLine,
  shownStatus,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { helpUrl } from "@agenteschat/client/lib/server";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  EmptyState,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type HeaderAction,
  type HeaderMenuItem,
  Locked,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { openPage } from "../ai/parts";
import { SetupWait } from "../computer/SetupWait";
import { RowBones } from "../roles/parts";
import { AgentComputers, HostComputerOff } from "../settings/ComputersScreen";
import { chooseAction, Gap, SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { firstUseCopy } from "../shared/first-use";
import { useDirectory } from "../shared/hooks";
import { Loaded } from "../shared/parts";
import { openProxy, useProxyWord } from "./ProxySection";
import { DevicePortrait, JoinRequestCard, StatusLine } from "./parts";
import { useDeviceMutation, useDevices } from "./queries";

export const openComputer = (id: string) => router.push(`/settings/devices/${id}`);
export const openPhone = (id: string) => router.push(`/settings/devices/phone/${id}`);
/** This phone's own guide: Android's setup, or the iPhone's steps on the Mac. */
export const openThisPhone = (machineId?: string) =>
  router.push({
    pathname: Platform.OS === "ios" ? "/settings/devices/iphone-setup" : "/settings/devices/android-setup",
    params: machineId ? { machine: machineId } : {},
  });

/**
 * Configurações › Dispositivos, as the web's: computers with the phones plugged into them nested under each (status
 * chip and words), the workspace's own computer first; the computers asking to join on top for whoever made their
 * link, with Let it join / Refuse; Connect a device and this phone's own guide; which computer each agent uses.
 */
export function DevicesScreen() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const pairs = can(org, "pair_computers");
  // Being deleted, what would change the workspace is greyed out, as on the web; each device still opens its page.
  const frozen = settingsFrozen(org, "devices");
  const list = useDevices("browsers");
  const setup = useComputerSetup(orgId);
  const view = setupView(setup.data, setup.dataUpdatedAt);
  const managed = useMachines(orgId).data?.find((m) => m.kind === "managed");
  const requests = list.data?.requests ?? [];
  const admin = can(org, "configure");
  const proxyWord = useProxyWord(null);
  const toast = useToast();
  const help = useDeviceMutation((api, id, on: boolean) => api.devices.setHelp(id, on));
  // A switch moves as it is tapped, and holds until the list is read again.
  const helpOn = (help.isPending ? help.variables : undefined) ?? list.data?.devicesHelp !== false;
  // Connecting is the bar's "+" (this phone is inside it); the proxy and how computers work, its "…".
  const more: HeaderMenuItem[] = [
    ...(admin
      ? [
          {
            label: proxyWord ? `${t("agentProxy.title")} · ${proxyWord}` : t("agentProxy.title"),
            icon: "wifi" as const,
            sf: "wifi" as const,
            onPress: () => openProxy(null),
          },
        ]
      : []),
    {
      label: t("computers.how"),
      icon: "help" as const,
      sf: "questionmark.circle" as const,
      onPress: () => openPage(helpUrl("computers", i18n.language)),
    },
  ];
  const actions: HeaderAction[] = [
    ...(pairs
      ? [
          {
            icon: "plus" as const,
            sf: "plus" as const,
            label: t("mobile.devices.connect.title"),
            disabled: frozen,
            onPress: () => router.push("/settings/devices/connect"),
          },
        ]
      : []),
    {
      icon: "more",
      sf: "ellipsis",
      label: t("mobile.devices.title"),
      onPress: () => chooseAction(t("mobile.devices.title"), more, t("common.cancel")),
      menu: more,
    },
  ];
  return (
    <SettingsPage
      title={t("mobile.devices.title")}
      actions={actions}
      onRefresh={() => Promise.allSettled([list.refetch(), setup.refetch()])}
    >
      {/* The workspace's own computer on its way: its wait until it is ready, then it is a row like the others. */}
      {setupPending(view) ? (
        <>
          <Gap />
          <GroupedList>
            <View style={styles.wait}>
              <SetupWait view={view} online={managed?.online ?? false} />
            </View>
          </GroupedList>
        </>
      ) : null}
      {requests.length > 0 ? (
        <Loaded>
          <GroupedHeader>{t("mobile.devices.join.header")}</GroupedHeader>
          <Locked when={frozen} readable style={styles.cards}>
            {requests.map((r) => (
              <JoinRequestCard key={r.id} request={r} />
            ))}
          </Locked>
        </Loaded>
      ) : null}
      <Gap />
      {list.isLoading ? (
        // The rows' shape while they load: nothing jumps when they come.
        <GroupedList>
          <RowBones />
          <RowBones name={56} />
        </GroupedList>
      ) : list.isError && !list.data ? (
        // A list that didn't load is not an empty one: what happened, and the way to ask again.
        <LoadFailed onRetry={() => void list.refetch()} />
      ) : (
        <DeviceList data={list.data} pairs={pairs} />
      )}
      <Locked when={frozen} readable>
        {/* Who can't connect a computer still lends this phone: its row, since there is no "+" to find it in. */}
        {pairs ? null : (
          <>
            <Gap />
            <GroupedList>
              <GroupedRow
                icon="join"
                label={Platform.OS === "ios" ? t("mobile.devices.iphone.title") : t("mobile.devices.android.entry")}
                chevron
                onPress={() => openThisPhone()}
              />
            </GroupedList>
          </>
        )}
        <HostComputerOff />
        <AgentComputers />
        {admin && list.data ? (
          <>
            <Gap />
            <GroupedList>
              <GroupedRow
                icon="bolt"
                label={t("devices.helpWorkspace")}
                labelLines={0}
                hint={{
                  name: t("common.about", { label: t("devices.helpWorkspace") }),
                  text: t("devices.helpWorkspaceHint"),
                }}
                toggle={helpOn}
                onPress={() =>
                  help.mutate(!helpOn, { onError: (err) => toast({ title: errorText(t, err), icon: "x" }) })
                }
              />
            </GroupedList>
          </>
        ) : null}
      </Locked>
    </SettingsPage>
  );
}

/**
 * Every computer and, under each, the phones it reaches and the viewer's browsers on it, then the browsers whose
 * computer isn't known under their own header (`deviceRows`, as the web's); each row opens its page.
 */
function DeviceList({ data, pairs }: { data: DevicesList | undefined; pairs: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory();
  // Who can't connect one reads who does instead.
  const copy = pairs
    ? ({ title: "mobile.devices.empty.title", text: "mobile.devices.empty.text" } as const)
    : firstUseCopy("computers", pairs);
  const rows = deviceRows(data?.devices ?? [], "all", "", data);
  // Nothing yet: what this place gives, in the words of an empty place; the rows under it are the way in.
  if (rows.length === 0) return <EmptyState size="inline" title={t(copy.title)} subtitle={t(copy.text)} />;
  const name = (d: ComputerDevice) =>
    computerName(t, org?.name ?? "", { kind: d.machineKind, name: d.name }, isPersonal(org));
  const access = (d: ComputerDevice | PhoneDevice, host?: ComputerDevice | null) =>
    accessText(t, d, (d.ownerUserId && dir.memberById.get(d.ownerUserId)?.name) || null, host);
  const split = rows.findIndex((r) => r.kind === "otherBrowsers");
  const lists = split < 0 ? [rows] : [rows.slice(0, split), rows.slice(split + 1)];
  // The tree's line goes on while a phone or browser of the same computer follows.
  const childAfter = (part: DeviceRow[], i: number) => {
    const next = part[i + 1];
    return (next?.kind === "phone" || next?.kind === "browser") && next.nested;
  };
  const tree = (part: DeviceRow[], i: number) => (childAfter(part, i) ? ("mid" as const) : ("end" as const));
  return lists.map((part, n) => (
    <Fragment key={n === 0 ? "devices" : "others"}>
      {n > 0 ? <GroupedHeader>{t("devices.browser.others")}</GroupedHeader> : null}
      <GroupedList>
        {part.map((row, i) => {
          if (row.kind === "computer") {
            const d = row.device;
            return (
              <GroupedRow
                key={d.id}
                leading={<DevicePortrait computer={d} />}
                label={name(d)}
                labelLines={2}
                sub={rowLine(computerKindText(t, d), access(d))}
                below={<StatusLine status={shownStatus(d)} />}
                chevron
                {...(childAfter(part, i) ? { tree: "host" as const } : {})}
                onPress={() => openComputer(d.id)}
              />
            );
          }
          if (row.kind === "phone") {
            const p = row.device;
            return (
              <GroupedRow
                key={p.id}
                leading={<DevicePortrait phone={p} />}
                label={p.name}
                labelLines={2}
                sub={rowLine(phoneLine(t, p), access(p, row.host)) || undefined}
                below={<StatusLine status={p.status} hostName={row.host ? name(row.host) : null} />}
                chevron
                tree={tree(part, i)}
                onPress={() => openPhone(p.id)}
              />
            );
          }
          if (row.kind !== "browser") return null;
          const b = row.browser;
          const host = row.host ? name(row.host) : null;
          return (
            <GroupedRow
              key={b.id}
              icon="globe"
              label={browserName(t, b, host)}
              labelLines={2}
              sub={browserLine(t, b, browserAccess(data, b).length, row.nested ? null : host)}
              below={<StatusLine status={browserStatus(b)} />}
              chevron
              {...(row.nested ? { tree: tree(part, i) } : {})}
              onPress={() =>
                router.push({ pathname: "/settings/devices/connect", params: { kind: "browser", profile: b.id } })
              }
            />
          );
        })}
      </GroupedList>
    </Fragment>
  ));
}

const styles = StyleSheet.create({
  wait: { padding: 16 },
  cards: { gap: 12 },
});
