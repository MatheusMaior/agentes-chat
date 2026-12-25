import { useWorkspaceApprovalsLevel } from "@agenteschat/client";
import { brandLook } from "@agenteschat/client/lib/brand-look";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { PLUGIN_OTHER, pluginCapabilities, pluginName, pluginWords } from "@agenteschat/client/lib/plugins";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  Disclosure,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  IconTile,
  RowPressable,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { CoverBarBackdrop, CoverParallax, useCoverScroll } from "@/ui/cover";
import { router } from "@/ui/navigation";
import { closeAgentChoose, openAgentChoose } from "../agents/agent-choose";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useOrgId } from "../shared/hooks";
import { PushedHeader } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { BrandArt } from "./BrandArt";
import { ConnectorIcon } from "./ConnectorIcon";
import { openService, useGallery } from "./ConnectorsScreen";
import { KindTag } from "./KindTag";
import { noticeIcon, PluginSheet } from "./PluginFlow";
import { defaultPluginAgent, type PluginTile, pluginAgents } from "./plugins";
import { MARK_SHADOW } from "./ServicePage";

/** The page's brand art, behind the bar and the mark, going into the page under it (a service page's). */
const SKY = 300;
/** The plugin's mark over its art. */
const MARK = 100;

/**
 * A plugin of the store (ADR 0280) on a page of its own, as a service's page and the web's plugin dialog: its mark on
 * its brand's art, its name with "Plugin" beside it, what it does; then the agent it goes on ("On ● <agent> ›", one
 * without it first, picked on the agents' own screen) and "Install on <agent>", which opens the install's sheet. Under
 * them what to know first (it isn't the service's own app; the person's account pays) with the store's other way to
 * the service, what the agent could do, and what it needs. Who manages connectors installs plugins; anyone else reads who does.
 */
export function PluginPage({ id }: { id: string }) {
  return (
    <SheetHostProvider>
      <Plugin id={id} />
    </SheetHostProvider>
  );
}

function Plugin({ id }: { id: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const g = useGallery("team");
  const plugin = g.plugins.find((p) => p.recipe.id === id);
  if (!plugin)
    return (
      <View style={[styles.fill, { backgroundColor: colors.grouped }]}>
        <PushedHeader title="" grouped />
        {!g.manages ? (
          <EmptyState
            size="inline"
            title={t(modeKey(g.org, "mobile.connectors.adminsOnly"), { org: g.org?.name ?? "" })}
          />
        ) : g.pluginCatalog.isLoading || g.installs.isLoading ? (
          <SkeletonList rows={4} />
        ) : g.pluginCatalog.isError ? (
          <LoadFailed onRetry={() => void g.pluginCatalog.refetch()} />
        ) : (
          <EmptyState size="inline" title={t("plugins.error.not_found")} />
        )}
      </View>
    );
  return <Page plugin={plugin} g={g} />;
}

function Page({ plugin, g }: { plugin: PluginTile; g: ReturnType<typeof useGallery> }) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const { recipe } = plugin;
  const words = pluginWords(recipe.id);
  const name = pluginName(t, recipe.id);
  const agents = pluginAgents(dir.agents);
  const [picked, setPicked] = useState<string | null>(null);
  const agent = defaultPluginAgent(agents, plugin.on, picked);
  const grammar = agent ? agentGrammar(agent.name) : null;
  const level = useWorkspaceApprovalsLevel(useOrgId());
  const caps = pluginCapabilities(t, (k) => i18n.exists(k), recipe.id, level);
  // The store's other way to its service, when it opens here (WhatsApp Business, the X connector).
  const otherId = PLUGIN_OTHER[recipe.id];
  const other = otherId ? g.list.find((d) => d.id === otherId && d.available) : undefined;
  const notice = recipe.notice && (words === "whatsapp" || words === "xApi") ? recipe.notice : null;
  useEffect(() => () => closeAgentChoose(), []);
  const choose = () => {
    if (!agent) return;
    openAgentChoose({
      title: t("plugins.agentLabel"),
      ids: agents.map((a) => a.id),
      picked: [agent.id],
      apply: ([id]) => setPicked(id ?? null),
    });
    router.push("/agent-choose");
  };
  const install = () => agent && g.sheet.open(<PluginSheet plugin={recipe.id} agentId={agent.id} />);
  const { y, onScroll } = useCoverScroll();
  const headerHeight = useHeaderHeight();

  return (
    <View style={[styles.fill, { backgroundColor: c.grouped }]}>
      {/* The clear bar over the art: the system's back alone (nothing of ours in it). */}
      <PushedHeader title="" plate solid={false} grouped />
      <Animated.ScrollView
        style={styles.fill}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <View>
          <CoverParallax y={y} style={styles.sky}>
            <BrandArt
              look={brandLook(plugin.iconUrl, plugin.brandColor)}
              template="pattern"
              surface={c.grouped}
              dark={scheme === "dark"}
              words="down"
            />
          </CoverParallax>
          <View style={[styles.hero, { paddingTop: insets.top + 58 }]}>
            <View style={[styles.mark, { boxShadow: MARK_SHADOW }]}>
              <ConnectorIcon def={plugin} label={name} size={MARK} />
            </View>
            <View style={styles.nameRow}>
              <Text variant="display2" style={styles.shrink} numberOfLines={2}>
                {name}
              </Text>
              <KindTag kind="plugin" />
            </View>
            <Text variant="small" tone="muted" style={styles.center} numberOfLines={3}>
              {t(`plugins.${words}.text`)}
            </Text>
            <View style={styles.act}>
              {agent && grammar ? (
                <>
                  <RowPressable
                    onPress={choose}
                    accessibilityRole="button"
                    accessibilityLabel={`${t("plugins.on")} ${agent.name}`}
                    accessibilityHint={t("plugins.agentLabel")}
                    style={styles.on}
                  >
                    <Text variant="small" tone="muted">
                      {t("plugins.on")}
                    </Text>
                    <AgentFace agentId={agent.id} size={20} live={false} />
                    <Text variant="small" style={styles.bold} numberOfLines={1}>
                      {agent.name}
                    </Text>
                    <Disclosure />
                  </RowPressable>
                  <View style={styles.button}>
                    <Button variant="primary" size="md" wide label={t("plugins.install", grammar)} onPress={install} />
                  </View>
                </>
              ) : (
                <Text variant="small" tone="muted" style={styles.center}>
                  {t("plugins.noAgents")}
                </Text>
              )}
            </View>
          </View>
        </View>

        <View style={styles.groups}>
          {/* What to know first, as a row of its own; the store's other way to the service under it. */}
          {notice ? (
            <GroupedList>
              <GroupedRow
                leading={<IconTile icon={noticeIcon(notice)} tint="orange" />}
                label={t(`plugins.${words}.notice.title`)}
                labelLines={0}
                sub={t(`plugins.${words}.notice.text`)}
                subLines={0}
              />
              {other ? (
                <GroupedRow
                  leading={<ConnectorIcon def={other} label="" size={30} />}
                  label={t(`plugins.${words}.notice.other`)}
                  labelLines={0}
                  chevron
                  onPress={() => openService(other.id, false)}
                />
              ) : null}
            </GroupedList>
          ) : null}
          {/* What the agent could do; what always asks for approval is the orange shield's row. */}
          {caps.length > 0 ? (
            <>
              <GroupedHeader>
                {grammar ? t("plugins.canTitle", grammar) : t("mobile.connectors.page.canTitle")}
              </GroupedHeader>
              <GroupedList>
                {caps.map((l) => (
                  <GroupedRow key={l.text} label={l.text} labelLines={0} />
                ))}
              </GroupedList>
            </>
          ) : null}
          <GroupedHeader>{t("plugins.needsTitle")}</GroupedHeader>
          <GroupedFooter>{t(`plugins.${words}.needs`)}</GroupedFooter>
        </View>
      </Animated.ScrollView>
      <CoverBarBackdrop y={y} from={SKY - headerHeight - 24} to={SKY - headerHeight} height={headerHeight} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: SKY },
  hero: { alignItems: "center", gap: 4, paddingHorizontal: 16, paddingBottom: 16 },
  mark: { marginBottom: 8, borderRadius: Math.round(MARK * 0.3) },
  // The name and "Plugin" on one line, centered on it (never on its baseline); a long name gives way first.
  nameRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, maxWidth: "100%" },
  shrink: { flexShrink: 1, textAlign: "center" },
  center: { textAlign: "center" },
  act: { alignSelf: "stretch", alignItems: "center", gap: 4, marginTop: 12 },
  on: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 8,
    maxWidth: "100%",
  },
  button: { alignSelf: "stretch", marginTop: 8 },
  bold: { fontWeight: "600", flexShrink: 1 },
  // The grouped lists at the screen's sides, under the hero.
  groups: { paddingHorizontal: 16, paddingTop: 8 },
});
