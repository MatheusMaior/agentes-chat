import { type ConnectLink, codingApps, useMachines } from "@agenteschat/client";
import { orcaNeedText, orcaSetup } from "@agenteschat/client/lib/coding-store";
import { newComputerOf } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, InkOrbit, Segmented } from "@/ui";
import { router } from "@/ui/navigation";
import { Note, Step, StepsCard } from "../ai/parts";
import { RowBones } from "../roles/parts";
import { CommandBlock, Gap, SettingsPage } from "../settings/parts";
import { useMeId } from "../shared/hooks";
import { BrowserScreen } from "./BrowserScreen";
import { openComputer, openThisPhone } from "./DevicesScreen";
import { type ConnectKind, joinFacts } from "./logic";
import { ConnectedHero, DevicePortrait, JoinRequestCard } from "./parts";
import { useConnectLink, useDeviceMutation, useDevices } from "./queries";
import { MachineToolButton } from "./ToolOneClick";

/** How often the list is read again while Orca is being set up on a computer. */
const ORCA_POLL_MS = 2000;

const openConnect = (kind: ConnectKind) => router.push({ pathname: "/settings/devices/connect", params: { kind } });

/**
 * Done, once the computer is in: the whole flow goes (its steps never stay under the computer's page, for the back to
 * walk through again), back to the devices' list, and the computer's page opens over it.
 */
const finishOn = (machineId: string) => {
  router.dismissTo("/settings/devices");
  openComputer(machineId);
};

/**
 * "Conectar um dispositivo": this phone (its own guide), another computer through the desktop app on it, or a server
 * (or a computer without the app) with a one-line link, which works once for 10 minutes and grants nothing by itself:
 * the computer that runs it asks to join, live here.
 */
export function ConnectScreen({
  kind,
  profile,
  codingApp,
}: {
  kind: ConnectKind | null;
  profile?: string;
  codingApp?: string;
}) {
  const { t } = useTranslation();
  const browsers = useDevices().data?.browsers;
  if (kind === "browser") return <BrowserScreen profile={profile} />;
  if (kind === "app") return <AppFlow codingApp={codingApp} />;
  if (kind) return <LinkFlow kind={kind} />;
  const ios = Platform.OS === "ios";
  return (
    <SettingsPage title={t("mobile.devices.connect.title")}>
      <GroupedHeader>{t("mobile.devices.connect.thisPhone")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="join"
          label={ios ? t("mobile.devices.iphone.title") : t("mobile.devices.android.entry")}
          sub={ios ? t("mobile.devices.connect.iphoneText") : t("mobile.devices.connect.androidText")}
          chevron
          onPress={() => openThisPhone()}
        />
      </GroupedList>
      <GroupedHeader>{t("mobile.devices.connect.computers")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="laptop"
          label={t("mobile.devices.connect.computer")}
          sub={t("mobile.devices.connect.computerText")}
          chevron
          onPress={() => openConnect("app")}
        />
        <GroupedRow
          icon="server"
          label={t("mobile.devices.connect.server")}
          sub={t("mobile.devices.connect.serverText")}
          chevron
          onPress={() => openConnect("server")}
        />
        {browsers ? (
          <GroupedRow
            icon="globe"
            label={t("devices.browser.extension")}
            sub={t("devices.browser.line")}
            chevron
            onPress={() => openConnect("browser")}
          />
        ) : null}
      </GroupedList>
      <GroupedFooter>{t("mobile.devices.connect.appNote")}</GroupedFooter>
    </SettingsPage>
  );
}

/**
 * Another computer: the desktop app on it, signed in as the person, asks before it connects, and it shows up here by
 * itself (the devices list stays live). A phone can't open the app for another computer, so there's no button for
 * it: the steps say what to do there, and a computer without the app gets one line instead.
 */
function AppFlow({ codingApp }: { codingApp?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const meId = useMeId();
  const forOrca = codingApp === "orca";
  const list = useDevices(forOrca && ORCA_POLL_MS);
  const orca = orcaSetup((forOrca && list.data?.devices) || [], meId ?? undefined);
  const [other, setOther] = useState(false);
  const machines = useMachines(
    org?.id ?? "",
    orca.waiting.some((row) => row.need === "commands"),
  ).data;
  // Ready before the screen opened is no news: the person is here to connect another computer.
  const before = useRef<Set<string> | null>(null);
  if (!before.current && list.data) before.current = new Set(orca.ready.map((d) => d.id));
  const orcaOn = orca.ready.find((d) => before.current && !before.current.has(d.id));
  const known = useRef<Set<string> | null>(null);
  // From a list read now, not the cache: a computer that joined while nothing watched isn't the new one.
  if (!known.current && list.data && !list.isFetching) known.current = new Set(list.data.devices.map((d) => d.id));
  const found = known.current ? newComputerOf(list.data?.devices, known.current, meId ?? undefined) : undefined;
  const state = found ? "done" : "now";
  if (orcaOn)
    return (
      <SettingsPage
        title={t("coding.orcaReady")}
        bottom={<Button variant="primary" wide label={t("mobile.common.done")} onPress={() => router.back()} />}
      >
        <View style={styles.live}>
          <Note icon="check">{t("mobile.devices.connect.appConnected", { name: orcaOn.name })}</Note>
        </View>
        <GroupedFooter>{t("coding.storeAfter")}</GroupedFooter>
      </SettingsPage>
    );
  return (
    <SettingsPage
      title={
        orca.waiting.length > 0 && !other
          ? t("connectors.connectName", { name: codingApps.orca.label })
          : t("mobile.devices.connect.computer")
      }
      {...(found && !forOrca
        ? {
            bottom: (
              <Button variant="primary" wide label={t("mobile.common.done")} onPress={() => finishOn(found.id)} />
            ),
          }
        : {})}
    >
      {orca.waiting.length > 0 ? (
        // Connected already: what each still needs for Orca. Connecting another is one touch away, never in the way.
        <>
          <GroupedHeader>{t("queue.spill.title")}</GroupedHeader>
          <GroupedList>
            {orca.waiting.map((row) => {
              const machine = row.need === "commands" && machines?.find((m) => m.id === row.device.id);
              return (
                <GroupedRow
                  key={row.device.id}
                  leading={<DevicePortrait computer={row.device} />}
                  label={row.device.name}
                  sub={orcaNeedText(t, row)}
                  subLines={0}
                  {...(machine
                    ? {
                        below: (
                          <View style={styles.allow}>
                            <MachineToolButton machine={machine} tool="commands" label={t("coding.orcaAllow")} />
                          </View>
                        ),
                      }
                    : {})}
                />
              );
            })}
          </GroupedList>
          {other ? (
            <GroupedHeader>{t("devices.computer.title")}</GroupedHeader>
          ) : (
            <Button variant="text" size="sm" label={t("devices.computer.title")} onPress={() => setOther(true)} />
          )}
        </>
      ) : forOrca ? (
        <GroupedFooter>{t("coding.storeOrcaSetup")}</GroupedFooter>
      ) : null}
      {codingApp === "maestri" ? <GroupedFooter>{t("coding.maestriSetup")}</GroupedFooter> : null}
      {orca.waiting.length > 0 && !other ? null : (
        <>
          <View style={styles.steps}>
            <StepsCard>
              <Step n={1} title={t("mobile.devices.connect.appStep1")} state={state} />
              <Step n={2} divider title={t("mobile.devices.connect.appStep2")} state={state} />
              <Step
                n={3}
                divider
                title={t("mobile.devices.connect.appStep3", { org: org?.name ?? "" })}
                state={state}
              />
            </StepsCard>
          </View>
          <GroupedFooter>{t("mobile.devices.connect.appShows")}</GroupedFooter>
          <View style={styles.live}>
            {found ? (
              <Note icon="check">{t("mobile.devices.connect.appConnected", { name: found.name })}</Note>
            ) : (
              <Note icon={<InkOrbit size={15} />} live>
                {t("mobile.devices.connect.appWaiting")}
              </Note>
            )}
            <View style={styles.inset}>
              <Button
                size="sm"
                variant="secondary"
                label={t("mobile.devices.connect.appLine")}
                onPress={() => openConnect("computer")}
              />
            </View>
          </View>
        </>
      )}
    </SettingsPage>
  );
}

/** One link: its line to paste (Linux and macOS, or Windows), then the computer asking to join, then joined. */
function LinkFlow({ kind }: { kind: "server" | "computer" }) {
  const { t } = useTranslation();
  const [link, setLink] = useState<ConnectLink | null>(null);
  const [shell, setShell] = useState<"unix" | "windows">("unix");
  const make = useDeviceMutation((api, orgId, k: "server" | "computer") => api.devices.createLink(orgId, k));
  const state = useConnectLink(link?.id ?? null).data;
  const again = () => make.mutate(kind, { onSuccess: setLink });
  // biome-ignore lint/correctness/useExhaustiveDependencies: one link per visit; "Make a new link" asks again
  useEffect(again, []);
  const title = kind === "server" ? t("mobile.devices.connect.server") : t("mobile.devices.connect.computer");
  const status = state?.status ?? "waiting";
  const name = state?.request ? state.request.name || state.request.hostname : "";
  const ended = status === "denied" || status === "expired";
  return (
    <SettingsPage
      title={title}
      {...(status === "joined" && state?.machineId
        ? {
            bottom: (
              <Button
                variant="primary"
                wide
                label={t("mobile.common.done")}
                onPress={() => (state.machineId ? finishOn(state.machineId) : undefined)}
              />
            ),
          }
        : {})}
    >
      {status === "joined" ? (
        <>
          <Gap />
          <ConnectedHero
            portrait={
              <DevicePortrait computer={{ os: state?.request?.os ?? "linux", status: { kind: "ready" } }} size={96} />
            }
            title={t("mobile.devices.connect.joined", { name })}
            line={state?.request ? joinFacts(t, state.request) : ""}
          />
        </>
      ) : status === "asking" && state?.request ? (
        <>
          <GroupedHeader>{t("mobile.devices.join.header")}</GroupedHeader>
          <JoinRequestCard request={state.request} />
        </>
      ) : (
        <>
          <Gap />
          {/* An ended link has no line left to pick: only why, and a new link. */}
          {ended ? null : (
            <>
              <Segmented
                items={[
                  { key: "unix", label: t("mobile.devices.connect.unix") },
                  { key: "windows", label: t("mobile.devices.connect.windows") },
                ]}
                value={shell}
                onChange={(k) => setShell(k as "unix" | "windows")}
                wide
              />
              <Gap />
              {link ? (
                <CommandBlock
                  sensitive
                  command={link.commands[shell]}
                  copiedTitle={t("mobile.devices.connect.copied")}
                />
              ) : make.isPending ? (
                // The line's place while it is made: nothing jumps when it comes.
                <GroupedList>
                  <RowBones name={80} />
                </GroupedList>
              ) : null}
              <GroupedFooter>{t("mobile.devices.connect.once")}</GroupedFooter>
            </>
          )}
          <View style={styles.live}>
            {make.isError ? (
              <Note icon="x">{errorText(t, make.error)}</Note>
            ) : ended ? (
              <Note icon="x">
                {status === "denied"
                  ? t("mobile.devices.connect.denied", { name })
                  : t("mobile.devices.connect.expired")}
              </Note>
            ) : link ? (
              <Note icon={<InkOrbit size={15} />} live>
                {t("mobile.devices.connect.waiting")}
              </Note>
            ) : null}
            {ended || make.isError ? (
              <View style={styles.inset}>
                <Button
                  size="sm"
                  variant="secondary"
                  label={t("mobile.devices.connect.again")}
                  disabled={make.isPending}
                  onPress={again}
                />
              </View>
            ) : null}
          </View>
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  allow: { paddingTop: 8, alignItems: "flex-start" },
  steps: { paddingTop: 12 },
  // The note and its button start where the footer's words above them do (the note pads itself by 4).
  live: { paddingHorizontal: 12, paddingTop: 16, gap: 12, alignItems: "flex-start" },
  inset: { paddingHorizontal: 4 },
});
