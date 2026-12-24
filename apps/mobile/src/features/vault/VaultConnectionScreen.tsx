import { useDeleteVaultConnection, useSyncVaultConnection, useVault } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import {
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type HeaderAction,
  type HeaderMenuItem,
  SkeletonList,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { chooseAction, confirmAction, Gap, SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useNow, useOrgId } from "../shared/hooks";
import { goBack, successHaptic } from "../shared/parts";
import { agentsSummary, connectionLine, connectionState, peopleSummary, vaultHref } from "./logic";
import { useVaultNames } from "./parts";

/**
 * A connected password manager (ADR 0144 §3): how it is (connected, syncing, or what went wrong in plain words), what
 * it reads and when it last did (with Reconnect under it while it's in error), and the default access its items follow;
 * "Sync now", Change sign-in details and Disconnect in the bar's "…".
 */
export function VaultConnectionScreen({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const names = useVaultNames();
  const now = useNow(60_000);
  const vault = useVault(orgId);
  const sync = useSyncVaultConnection(orgId);
  const remove = useDeleteVaultConnection(orgId);
  const conn = vault.data?.connections.find((x) => x.id === id);
  if (!conn) {
    return (
      <SettingsPage title={t("settings.section.vault")}>
        {vault.isError ? (
          <LoadFailed onRetry={() => void vault.refetch()} />
        ) : vault.isSuccess && !vault.isFetching ? (
          // Gone only once the Vault is read again: a connection just made opens here while the Vault refetches.
          <View style={styles.note}>
            <Note icon="x">{t("mobile.vault.connection.gone")}</Note>
          </View>
        ) : (
          <SkeletonList rows={4} />
        )}
      </SettingsPage>
    );
  }
  const failed = (err: unknown) => toast({ title: errorText(t, err, i18n.language), icon: "x" });
  const state = connectionState(conn);
  const editable = conn.can.edit;
  const syncing = conn.status === "syncing" || sync.isPending;
  const scopeName = conn.scope === "personal" ? t("mobile.vault.tab.personal") : t("mobile.vault.tab.team");
  const openAccess = () => router.push(vaultHref.connectionAccess(conn.id) as never);
  const askDisconnect = () =>
    confirmAction({
      title: t("mobile.vault.connection.disconnectTitle", { name: conn.name }),
      text: t("mobile.vault.connection.disconnectText", { name: conn.name, count: conn.itemCount }),
      action: t("mobile.vault.connection.disconnect"),
      cancel: t("mobile.common.cancel"),
      onConfirm: () =>
        remove.mutate(conn.id, {
          onSuccess: () => {
            successHaptic();
            toast({ title: t("mobile.vault.connection.disconnected", { name: conn.name }) });
            goBack();
          },
          onError: failed,
        }),
    });

  const syncNow = () =>
    sync.mutate(conn.id, {
      onSuccess: (done) =>
        toast({
          title: done.status === "error" ? t(connectionState(done).key) : t("mobile.vault.connection.syncDone"),
          icon: done.status === "error" ? "x" : "check",
        }),
      onError: failed,
    });
  // A connection in error keeps its way out on the page: sign in again, under the line that says what went wrong.
  // A full Vault isn't fixed by reconnecting (ADR 0144 §3).
  const broken = conn.status === "error" && conn.errorCode !== "too_many_items";
  const reconnect = () => router.push(vaultHref.reconnect(conn.kind, conn.id) as never);
  // Sync, change sign-in details and disconnect: secondary, in the bar's "…"; the page shows the state and who uses it.
  const choices: HeaderMenuItem[] = [
    {
      label: syncing ? t("mobile.vault.connection.syncing") : t("mobile.vault.connection.sync"),
      icon: "down",
      sf: "arrow.down",
      disabled: syncing,
      onPress: () => {
        if (!syncing) syncNow();
      },
    },
    ...(broken
      ? []
      : [
          {
            label: t("mobile.vault.connection.change"),
            icon: "pen",
            sf: "pencil",
            onPress: reconnect,
          } satisfies HeaderMenuItem,
        ]),
    {
      label: t("mobile.vault.connection.disconnect"),
      icon: "trash",
      sf: "trash",
      destructive: true,
      onPress: askDisconnect,
    },
  ];
  const more: HeaderAction = {
    icon: "more",
    sf: "ellipsis",
    label: conn.name,
    disabled: remove.isPending,
    onPress: () => chooseAction(conn.name, choices, t("common.cancel")),
    menu: choices,
  };
  return (
    <SettingsPage title={conn.name} subtitle={scopeName} {...(editable ? { actions: [more] } : {})}>
      <Gap />
      <GroupedList>
        <GroupedRow
          icon={state.icon}
          label={t(state.key)}
          labelLines={3}
          sub={connectionLine(t, i18n.language, conn, new Date(now))}
          subLines={2}
        />
        {editable && broken ? (
          <GroupedRow icon="pen" label={t("mobile.vault.connection.reconnect")} chevron onPress={reconnect} />
        ) : null}
      </GroupedList>
      {conn.leftOut ? (
        <View style={styles.note}>
          <Note icon="info">
            {t(`vault.connections.leftOut.${conn.leftOut.reason}`, { count: conn.leftOut.count, name: conn.name })}
          </Note>
        </View>
      ) : null}

      <GroupedHeader>{t("mobile.vault.access.defaultTitle")}</GroupedHeader>
      <GroupedList>
        {conn.scope === "team" ? (
          <GroupedRow
            icon="person"
            label={t("mobile.vault.access.people")}
            value={peopleSummary(t, conn.scope, conn.access, names)}
            chevron={editable}
            {...(editable ? { onPress: openAccess } : {})}
          />
        ) : null}
        <GroupedRow
          icon="agent"
          label={t("mobile.vault.access.agents")}
          value={agentsSummary(t, conn.access, names)}
          chevron={editable}
          {...(editable ? { onPress: openAccess } : {})}
        />
      </GroupedList>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 4, paddingTop: 10 },
});
