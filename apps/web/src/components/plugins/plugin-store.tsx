import type { PluginRecipe } from "@agenteschat/client";
import { pluginName, pluginWords } from "@agenteschat/client/lib/plugins";
import { Alert, Button, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import "@/components/plugins.css";

/*
 * Plugins in the connectors store (ADR 0280): their marks, what an entry is beside its name and the notice a plugin's
 * page opens with. Their words are the client's (`@agenteschat/client/lib/plugins`), shared with the phone.
 */

export { type PluginWords, pluginName, pluginWords } from "@agenteschat/client/lib/plugins";

/** A plugin's mark: one of ours in `/connectors/`, in its brand's color. */
export const pluginMark = (recipe: Pick<PluginRecipe, "brand" | "brandColor">) => ({
  iconUrl: `/connectors/${recipe.brand}.svg`,
  brandColor: recipe.brandColor,
});

export function PluginMark({ recipe, size = "md" }: { recipe: PluginRecipe; size?: "sm" | "md" | "lg" }) {
  const { t } = useTranslation();
  return <ConnectorIcon def={pluginMark(recipe)} label={pluginName(t, recipe.id)} size={size} />;
}

/** The connection type shown beside the app name in the store. */
export type StoreKind = "plugin" | "mcp" | "computer";

export function KindTag({ kind }: { kind: StoreKind }) {
  const { t } = useTranslation();
  return (
    <span className="store-kind">
      <Icon name={kind === "computer" ? "computer" : kind === "plugin" ? "agent" : "plug"} size={14} inline />
      <span className="store-kind__text">{kind === "computer" ? t("coding.computer") : t(`plugins.kind.${kind}`)}</span>
    </span>
  );
}

/**
 * What to know before installing, first on a plugin's page: it isn't the service's own app, or the person's account
 * pays for its use; and the store's other way to the same service, when it has one (`onOther`).
 */
export function PluginNotice({ recipe, onOther }: { recipe: PluginRecipe; onOther?: () => void }) {
  const { t } = useTranslation();
  if (!recipe.notice) return null;
  const words = pluginWords(recipe.id);
  if (words !== "whatsapp" && words !== "xApi") return null;
  return (
    <Alert tone="neutral" icon={recipe.notice === "paid" ? "coin" : "alert"} iconTone="warn" className="plugin-notice">
      <b>{t(`plugins.${words}.notice.title`)}</b>
      <span className="plugin-notice__text">{t(`plugins.${words}.notice.text`)}</span>
      {onOther && (
        <Button variant="link" className="plugin-notice__other" onClick={onOther}>
          {t(`plugins.${words}.notice.other`)}
          <Icon name="chevronRight" size={14} />
        </Button>
      )}
    </Alert>
  );
}
