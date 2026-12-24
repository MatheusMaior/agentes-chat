import type { DevicesList, PersonalBrowser } from "@agenteschat/client";
import { BROWSER_EXTENSION_STORE_URL } from "@agenteschat/client/lib/browser-extension";
import { computerName } from "@agenteschat/client/lib/computer";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import {
  browserAccess,
  browserHostChoices,
  browserName,
  browserPairingText,
  browserStatus,
  LINK_POLL_MS,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Locked, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { RowBones } from "../roles/parts";
import { CommandBlock, chooseAction, confirmAction, Gap, SettingsPage } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId, useNow } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { DeviceNameField, StatusLine } from "./parts";
import { useDeviceMutation, useDevices } from "./queries";

/**
 * A profile can be paired from the phone, but site and action confirmations stay in the browser itself. The agents go
 * with the code, so the browser is ready as it connects.
 */
export function BrowserScreen({ profile }: { profile?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const make = useDeviceMutation((api, id, agentIds: string[]) => api.devices.pairBrowser(id, { agentIds }));
  const [chosen, setChosen] = useState<string[]>();
  const pair = make.data;
  const now = useNow(pair ? 1000 : 60_000);
  const expired = !!pair && Date.parse(pair.expiresAt) <= now;
  const list = useDevices(pair && !expired ? LINK_POLL_MS : "browsers");
  const browser = list.data?.browsers?.find((b) => b.id === (profile ?? pair?.id));
  // Empty from a server that doesn't take them with the code: they are chosen once the browser connects.
  const agents = list.data?.browserAgents ?? [];
  const offered = agents.map((a) => a.id);
  // They start on, as on a browser connected by code alone: the person switches off the ones they don't want here.
  const allowed = (chosen ?? offered).filter((id) => offered.includes(id));
  // The phone can't install it: the person opens the Chrome Web Store link on their computer.
  const copyStoreLink = async () => {
    const copied = await copyText(BROWSER_EXTENSION_STORE_URL, {
      confirm: () => toast({ title: t("common.copied") }),
    });
    if (!copied) toast({ title: t("common.unknownError"), icon: "x" });
  };
  if (browser && list.data) return <Profile key={browser.id} browser={browser} list={list.data} />;
  return (
    <SettingsPage
      title={t("devices.browser.connect")}
      onRefresh={() => list.refetch()}
      frozen={settingsFrozen(org, "devices")}
      locked={make.isPending}
    >
      <Gap />
      {list.isError && !list.data ? (
        <LoadFailed onRetry={() => void list.refetch()} />
      ) : profile ? (
        list.isLoading ? (
          <GroupedList>
            <RowBones />
          </GroupedList>
        ) : (
          <EmptyState title={t("devices.notFound")} />
        )
      ) : (
        <>
          <Note icon="globe">{t("devices.browser.setup")}</Note>
          <Gap />
          {pair && !expired ? (
            <>
              <CommandBlock sensitive command={browserPairingText(pair)} copiedTitle={t("common.copied")} />
              <GroupedFooter>{t("devices.browser.paste")}</GroupedFooter>
            </>
          ) : (
            <>
              <Note icon={expired ? "x" : "globe"}>
                {t(expired ? "devices.browser.expired" : "devices.browser.access")}
              </Note>
              {agents.length ? (
                <>
                  <GroupedHeader>{t("devices.browser.agents")}</GroupedHeader>
                  <AgentToggles agents={agents} allowed={allowed} onChange={setChosen} />
                </>
              ) : null}
              <Gap />
              <Button
                variant="primary"
                wide
                label={t("devices.browser.generate")}
                disabled={!can(org, "pair_computers") || !list.data || (agents.length > 0 && !allowed.length)}
                loading={make.isPending}
                onPress={() => make.mutate(allowed)}
              />
            </>
          )}
          <Gap />
          <Button
            variant="secondary"
            wide
            wrap
            label={t("devices.browser.copyLink")}
            onPress={() => void copyStoreLink()}
          />
          {make.isError && <Note icon="x">{errorText(t, make.error)}</Note>}
        </>
      )}
    </SettingsPage>
  );
}

/** The agents that may use a browser of the person's. */
function AgentToggles({
  agents,
  allowed,
  onChange,
}: {
  agents: NonNullable<DevicesList["browserAgents"]>;
  allowed: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <GroupedList>
      {agents.map((a) => (
        <GroupedRow
          key={a.id}
          label={a.name}
          leading={<Face who={{ type: "agent", id: a.id }} size={26} live={false} />}
          labelLines={2}
          toggle={allowed.includes(a.id)}
          onPress={() => onChange(allowed.includes(a.id) ? allowed.filter((id) => id !== a.id) : [...allowed, a.id])}
        />
      ))}
    </GroupedList>
  );
}

function Profile({ browser, list }: { browser: PersonalBrowser; list: DevicesList }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const meId = useMeId();
  const edit = can(org, "pair_computers");
  const hosts = browserHostChoices(list.devices, meId ?? "");
  const hostName = (id: string) => {
    const host = hosts.find((h) => h.id === id);
    return host ? computerName(t, org?.name ?? "", { kind: host.machineKind, name: host.name }, isPersonal(org)) : null;
  };
  const [machineId, setMachineId] = useState(() => hosts.find((h) => h.id === browser.machineId)?.id ?? "");
  const shown = (id: string) => browserName(t, browser, hostName(id));
  const [name, setName] = useState(() => shown(machineId));
  const saved = shown(browser.machineId ?? "");
  const [agents, setAgents] = useState(() => browserAccess(list, browser).map((a) => a.id));
  const save = useDeviceMutation((api, id, _: undefined) =>
    api.devices.updateBrowser(id, browser.id, {
      agentIds: agents,
      // Its computer's name stays automatic: only a name the person typed is saved.
      ...(name.trim() !== shown(machineId) ? { name: name.trim() } : {}),
      ...(machineId !== (browser.machineId ?? "") ? { machineId: machineId || null } : {}),
    }),
  );
  const pickHost = (id: string) => {
    // A name that still reads as its computer's follows the new one.
    if (name === shown(machineId)) setName(shown(id));
    setMachineId(id);
  };
  const remove = useDeviceMutation((api, id, _: undefined) => api.devices.removeBrowser(id, browser.id));
  const busy = save.isPending || remove.isPending;
  const done = {
    onSuccess: () => router.dismissTo("/settings/devices"),
    onError: (err: unknown) => toast({ title: errorText(t, err), icon: "x" }),
  };
  return (
    <SettingsPage
      title={saved}
      frozen={settingsFrozen(org, "devices")}
      locked={busy}
      busy={remove.isPending}
      bottom={
        edit ? (
          <Button
            variant="primary"
            wide
            label={t("common.save")}
            disabled={!name.trim() || busy}
            loading={save.isPending}
            onPress={() => save.mutate(undefined, done)}
          />
        ) : undefined
      }
    >
      <Gap />
      <Locked when={!edit} readable>
        <GroupedList>
          <DeviceNameField name={name} onChange={setName} maxLength={60} disabled={busy || !edit} />
          <GroupedRow
            label={t("devices.browser.title")}
            icon="globe"
            below={<StatusLine status={browserStatus(browser)} />}
          />
          {hosts.length > 0 ? (
            <GroupedRow
              label={t("devices.browser.runsOn")}
              value={hostName(machineId) ?? t("devices.browser.otherComputer")}
              chevron
              disabled={busy || !edit}
              onPress={() =>
                chooseAction(
                  t("devices.browser.runsOn"),
                  [
                    ...hosts.map((h) => ({ label: hostName(h.id) ?? h.name, onPress: () => pickHost(h.id) })),
                    { label: t("devices.browser.otherComputer"), onPress: () => pickHost("") },
                  ],
                  t("common.cancel"),
                )
              }
            />
          ) : null}
        </GroupedList>
        <GroupedHeader>{t("devices.browser.agents")}</GroupedHeader>
        {list.browserAgents?.length ? (
          <AgentToggles agents={list.browserAgents} allowed={agents} onChange={setAgents} />
        ) : (
          <GroupedFooter>{t("devices.browser.empty")}</GroupedFooter>
        )}
        <GroupedFooter>{t("devices.browser.access")}</GroupedFooter>
      </Locked>
      <Gap />
      <GroupedList>
        <GroupedRow
          danger
          icon="x"
          label={t("devices.remove")}
          disabled={busy}
          onPress={() =>
            confirmAction({
              title: t("devices.removeTitle", { name: saved }),
              text: t("devices.browser.remove"),
              action: t("devices.remove"),
              cancel: t("common.cancel"),
              onConfirm: () => remove.mutate(undefined, done),
            })
          }
        />
      </GroupedList>
    </SettingsPage>
  );
}
