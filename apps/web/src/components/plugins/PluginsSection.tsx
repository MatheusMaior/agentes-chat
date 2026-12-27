import {
  type PluginInstall,
  type PluginRecipe,
  pluginBusy,
  pluginStopped,
  resumesPlugin,
  usePluginCatalog,
  usePlugins,
  useRemovePlugin,
} from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { pluginErrorText } from "@agenteschat/client/lib/plugins";
import { AvatarStack, Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StoreItemOpen } from "@/components/ConnectorCatalog";
import { FlowTitle } from "@/components/FlowTitle";
import { useOrg } from "@/components/org-context";
import { PluginFlow, type PluginFlowState } from "@/components/plugins/PluginFlow";
import { PluginMark, pluginName } from "@/components/plugins/plugin-store";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * Settings › Connectors' plugins (ADR 0280), for who manages connectors: a line each with its account and its state in
 * words, and its agent; what needs the person (their install mid-way, one that stopped or signed out) is the line's
 * button. A line opens the plugin: where it runs, its version, and Remove.
 */
export function PluginsSection() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const catalog = usePluginCatalog(org.id);
  const installs = usePlugins(org.id);
  const [flow, setFlow] = useState<PluginFlowState | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const recipes = catalog.data?.plugins ?? [];
  const list = (installs.data ?? []).filter((p) => recipes.some((r) => r.id === p.plugin));
  const exists = (key: string) => i18n.exists(key);
  const agentOf = (p: PluginInstall) => dir.anyAgent(p.agentId)?.name ?? t("channel.unknownAgent");
  const open = list.find((p) => p.id === shown) ?? null;
  if (list.length === 0 && !flow) return null;
  return (
    <section className="store-sec" aria-labelledby="sec-plugins">
      <div className="store-sec__head">
        <h3 id="sec-plugins">{t("plugins.settings.title")}</h3>
      </div>
      <ul className="store-list">
        {list.map((p) => {
          const recipe = recipes.find((r) => r.id === p.plugin) as PluginRecipe;
          const agentName = agentOf(p);
          const name = pluginName(t, p.plugin);
          const stopped = pluginStopped(p, me.user.id);
          return (
            <li key={p.id} className="store-item store-item--link">
              <StoreItemOpen onClick={() => setShown(p.id)}>
                <PluginMark recipe={recipe} />
                <span className="store-item__text">
                  <b className="ac-captop">{name}</b>
                  <small>
                    <PluginState install={p} errorText={pluginErrorText(t, exists, p)} />
                  </small>
                </span>
              </StoreItemOpen>
              {resumesPlugin(p, me.user.id) || stopped ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setFlow({ plugin: p.plugin, agentId: p.agentId, installId: stopped ? null : p.id })}
                >
                  {t(stopped ? "plugins.settings.reconnect" : "plugins.settings.resume")}
                </Button>
              ) : (
                <span className="store-who">
                  <AvatarStack>
                    <AgentAvatar agentId={p.agentId} name={agentName} size="xs" />
                  </AvatarStack>
                  {agentName}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <PluginFlow
        flow={flow}
        recipes={recipes}
        xCallbackUrl={catalog.data?.xCallbackUrl ?? ""}
        onChange={setFlow}
        onClose={() => setFlow(null)}
      />
      <PluginDetails
        install={open}
        recipe={open ? (recipes.find((r) => r.id === open.plugin) ?? null) : null}
        agentName={open ? agentOf(open) : ""}
        errorText={open ? pluginErrorText(t, exists, open) : ""}
        onClose={() => setShown(null)}
      />
    </section>
  );
}

/**
 * A plugin's account and state in words: the state alone when it needs the person, in the warn tone. A sign-in waits
 * for who started it: to anyone else, the install is under way until its code runs out, and stopped then.
 */
function PluginState({ install, errorText }: { install: PluginInstall; errorText: string }) {
  const { t } = useTranslation();
  const { me } = useOrg();
  if (pluginStopped(install, me.user.id)) return <span className="plugin-warn">{errorText}</span>;
  if (install.status === "waiting" && resumesPlugin(install, me.user.id))
    return <span className="plugin-warn">{t("plugins.state.waiting")}</span>;
  if (pluginBusy(install)) return <>{t("plugins.state.installing")}</>;
  return <>{[install.account, t("plugins.state.ready")].filter(Boolean).join(" · ")}</>;
}

/**
 * One plugin: its account and state as the line under its name (a sentence when it needs the person), then its agent,
 * computer and version as the store's strip says a service's facts, at the flow's width so each fits its column;
 * Remove asks once in the same dialog (the program leaves the computer, the account signs out, its keys leave the
 * Vault).
 */
function PluginDetails({
  install,
  recipe,
  agentName,
  errorText,
  onClose,
}: {
  install: PluginInstall | null;
  recipe: PluginRecipe | null;
  agentName: string;
  errorText: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const remove = useRemovePlugin(org.id);
  const [asking, setAsking] = useState(false);
  const words = install ? { ...agentGrammar(agentName), plugin: pluginName(t, install.plugin) } : null;
  const close = () => {
    setAsking(false);
    onClose();
  };
  return (
    <Dialog
      open={install !== null && recipe !== null}
      onOpenChange={(o) => !o && close()}
      title={
        install && recipe && words ? (
          <FlowTitle tile={<PluginMark recipe={recipe} size="lg" />}>
            {asking ? t("plugins.settings.removeTitle", words) : t("plugins.flow.title", words)}
          </FlowTitle>
        ) : (
          ""
        )
      }
      description={
        asking ? (
          t("plugins.settings.removeText")
        ) : install ? (
          <PluginState install={install} errorText={errorText} />
        ) : undefined
      }
      closeLabel={t("common.close")}
      className="cflow"
    >
      {install && !asking && (
        <DialogBody className="cflow__body">
          <dl className="store-strip">
            <div>
              <dt>{t("plugins.agentLabel")}</dt>
              <dd>{agentName}</dd>
            </div>
            {install.machine && (
              <div>
                <dt>{t("plugins.settings.computerLabel")}</dt>
                <dd>{install.machine.name}</dd>
              </div>
            )}
            {install.version && (
              <div>
                <dt>{t("plugins.settings.versionLabel")}</dt>
                <dd>{install.version}</dd>
              </div>
            )}
          </dl>
        </DialogBody>
      )}
      <DialogFooter bar={!asking}>
        {asking ? (
          <>
            <Button onClick={() => setAsking(false)}>{t("common.cancel")}</Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              disabled={remove.isPending}
              onClick={() => {
                if (!install || !words) return;
                remove.mutate(install.id, {
                  onSuccess: () => {
                    toast.show(t("plugins.settings.removed", words));
                    close();
                  },
                });
              }}
            >
              {t("plugins.settings.remove")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="danger" onClick={() => setAsking(true)}>
              {t("plugins.settings.remove")}
            </Button>
            <Button variant="primary" onClick={close}>
              {t("plugins.flow.done")}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
