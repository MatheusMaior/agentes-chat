import {
  type PluginInstall,
  type PluginRecipe,
  usePluginCatalog,
  usePlugins,
  useRemovePlugin,
} from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { pluginErrorText, pluginName } from "@agenteschat/client/lib/plugins";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { EmptyState, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { confirmAction, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { goBack, successHaptic } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { ConnectorIcon } from "./ConnectorIcon";
import { connectorsHref } from "./nav";
import { PluginSheet } from "./PluginFlow";
import { installLine, installOpens, pluginMarkOf } from "./plugins";

/** A row's mark, as the connected services' rows. */
const ROW_MARK = 30;

/** An installed plugin's own screen (its agent, computer and version; Remove). */
export const openInstalledPlugin = (id: string) =>
  router.push(connectorsHref(`/installed/${encodeURIComponent(id)}`) as never);

/** What an installed plugin's row says under its name, by its state (the web's `PluginState`). */
function useInstallLine() {
  const { t, i18n } = useTranslation();
  const meId = useMeId() ?? "";
  return (install: PluginInstall) =>
    installLine(install, meId, {
      ready: t("plugins.state.ready"),
      installing: t("plugins.state.installing"),
      waiting: t("plugins.state.waiting"),
      stopped: pluginErrorText(t, (key) => i18n.exists(key), install),
    });
}

/**
 * The team's installed plugins (ADR 0280), a group of Conectores of their own as on the web's Settings › Connectors:
 * each row its mark, name and agent, its state under it (in amber when it needs the person). One of theirs under way
 * opens its install where it is, one that stopped starts it again, one in use opens its screen.
 */
export function InstalledPlugins({
  installs,
  recipes,
}: {
  installs: readonly PluginInstall[];
  recipes: readonly PluginRecipe[];
}) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const line = useInstallLine();
  const list = installs.filter((p) => recipes.some((r) => r.id === p.plugin));
  if (list.length === 0) return null;
  const open = (p: PluginInstall) => {
    const opens = installOpens(p, meId);
    if (opens === "page") return openInstalledPlugin(p.id);
    sheet.open(<PluginSheet plugin={p.plugin} agentId={p.agentId} installId={opens === "flow" ? p.id : null} />);
  };
  return (
    <>
      <GroupedHeader>{`${t("plugins.settings.title")} · ${list.length}`}</GroupedHeader>
      <GroupedList>
        {list.map((p) => {
          const recipe = recipes.find((r) => r.id === p.plugin) as PluginRecipe;
          const name = pluginName(t, p.plugin);
          const agent = dir.anyAgent(p.agentId)?.name ?? t("channel.unknownAgent");
          const said = line(p);
          return (
            <GroupedRow
              key={p.id}
              leading={<ConnectorIcon def={pluginMarkOf(recipe)} label={name} size={ROW_MARK} />}
              label={`${name} · ${agent}`}
              sub={said.text}
              {...(said.amber ? { subTone: "amber" as const } : {})}
              chevron
              onPress={() => open(p)}
            />
          );
        })}
      </GroupedList>
    </>
  );
}

/**
 * An installed plugin's screen, pushed from its row: its state, then its agent, computer and version as the web's
 * details; Remove asks once (the program leaves the computer, the account signs out, its keys leave the Vault).
 */
export function InstalledPluginScreen({ id }: { id: string }) {
  return (
    <SheetHostProvider>
      <Installed id={id} />
    </SheetHostProvider>
  );
}

function Installed({ id }: { id: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const failed = useErrorToast();
  const catalog = usePluginCatalog(orgId);
  const installs = usePlugins(orgId);
  const remove = useRemovePlugin(orgId);
  const line = useInstallLine();
  const install = (installs.data ?? []).find((p) => p.id === id);
  const recipe = install ? catalog.data?.plugins.find((r) => r.id === install.plugin) : undefined;
  const loading = !install && (installs.isPending || catalog.isPending);
  const agentName = install ? (dir.anyAgent(install.agentId)?.name ?? t("channel.unknownAgent")) : "";
  const words = install ? { ...agentGrammar(agentName), plugin: pluginName(t, install.plugin) } : null;
  const said = install ? line(install) : null;
  const ask = () => {
    if (!install || !words) return;
    confirmAction({
      title: t("plugins.settings.removeTitle", words),
      text: t("plugins.settings.removeText"),
      action: t("plugins.settings.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        remove.mutate(install.id, {
          onSuccess: () => {
            successHaptic();
            toast({ title: t("plugins.settings.removed", words), icon: "check" });
            goBack();
          },
          onError: failed,
        }),
    });
  };
  return (
    <SettingsPage title={words ? words.plugin : t("plugins.settings.title")} locked={remove.isPending}>
      {install && recipe && words && said ? (
        <>
          <View style={styles.head}>
            <ConnectorIcon def={pluginMarkOf(recipe)} label={words.plugin} size={64} />
          </View>
          <GroupedList>
            <GroupedRow
              label={t("plugins.agentLabel")}
              value={agentName}
              valueLeading={<AgentFace agentId={install.agentId} size={22} />}
            />
            {install.machine ? (
              <GroupedRow label={t("plugins.settings.computerLabel")} value={install.machine.name} />
            ) : null}
            {install.version ? <GroupedRow label={t("plugins.settings.versionLabel")} value={install.version} /> : null}
          </GroupedList>
          <GroupedFooter>{said.text}</GroupedFooter>
          <View style={styles.group}>
            <GroupedList>
              <GroupedRow
                label={t("plugins.settings.removeName", words)}
                danger
                centered
                onPress={ask}
                disabled={remove.isPending}
              />
            </GroupedList>
          </View>
        </>
      ) : loading ? (
        <SkeletonList rows={3} />
      ) : installs.isError || catalog.isError ? (
        <LoadFailed onRetry={() => void Promise.all([installs.refetch(), catalog.refetch()])} />
      ) : (
        <EmptyState size="inline" title={t("common.gone")} />
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", paddingTop: 4, paddingBottom: 24 },
  group: { marginTop: 32 },
});
