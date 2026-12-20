import type { DevicesList, PersonalBrowser } from "@agenteschat/client";
import { BROWSER_EXTENSION_STORE_URL } from "@agenteschat/client/lib/browser-extension";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { browserAccess, browserPairingText, browserStatus, LINK_POLL_MS } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Locked, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { RowBones } from "../roles/parts";
import { CommandBlock, confirmAction, Gap, SettingsPage } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useNow } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { DeviceNameField, StatusLine } from "./parts";
import { useDeviceMutation, useDevices } from "./queries";

/** A profile can be paired from the phone, but site and action confirmations stay in the browser itself. */
export function BrowserScreen({ profile }: { profile?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const make = useDeviceMutation((api, id, _: undefined) => api.devices.pairBrowser(id));
  const pair = make.data;
  const now = useNow(pair ? 1000 : 60_000);
  const expired = !!pair && Date.parse(pair.expiresAt) <= now;
  const list = useDevices(pair && !expired ? LINK_POLL_MS : "browsers");
  const browser = list.data?.browsers?.find((b) => b.id === (profile ?? pair?.id));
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
              <Gap />
              <Button
                variant="primary"
                wide
                label={t("devices.browser.generate")}
                disabled={!can(org, "pair_computers")}
                loading={make.isPending}
                onPress={() => make.mutate(undefined)}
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

function Profile({ browser, list }: { browser: PersonalBrowser; list: DevicesList }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const edit = can(org, "pair_computers");
  const [name, setName] = useState(browser.name);
  const [agents, setAgents] = useState(() => browserAccess(list, browser).map((a) => a.id));
  const save = useDeviceMutation((api, id, _: undefined) =>
    api.devices.updateBrowser(id, browser.id, { name: name.trim(), agentIds: agents }),
  );
  const remove = useDeviceMutation((api, id, _: undefined) => api.devices.removeBrowser(id, browser.id));
  const busy = save.isPending || remove.isPending;
  const done = {
    onSuccess: () => router.dismissTo("/settings/devices"),
    onError: (err: unknown) => toast({ title: errorText(t, err), icon: "x" }),
  };
  return (
    <SettingsPage
      title={browser.name}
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
        </GroupedList>
        <GroupedHeader>{t("devices.browser.agents")}</GroupedHeader>
        {list.browserAgents?.length ? (
          <GroupedList>
            {list.browserAgents.map((a) => (
              <GroupedRow
                key={a.id}
                label={a.name}
                leading={<Face who={{ type: "agent", id: a.id }} size={26} live={false} />}
                labelLines={2}
                toggle={agents.includes(a.id)}
                onPress={() =>
                  setAgents((ids) => (ids.includes(a.id) ? ids.filter((id) => id !== a.id) : [...ids, a.id]))
                }
              />
            ))}
          </GroupedList>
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
              title: t("devices.removeTitle", { name: browser.name }),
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
