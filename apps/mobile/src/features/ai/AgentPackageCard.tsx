import { type Message, type PackageCard, useDecidePackage, usePackageReview } from "@agenteschat/client";
import { packageFan, packageSections, packageWords } from "@agenteschat/client/lib/action-cards";
import { MCP_ICON } from "@agenteschat/client/lib/connector-use";
import { errorText } from "@agenteschat/client/lib/errors";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { type PackageMcpRow, usePackageMcps } from "@agenteschat/client/lib/package-mcps";
import { type PackagePluginRow, usePackagePlugins } from "@agenteschat/client/lib/package-plugins";
import { can } from "@agenteschat/client/lib/permissions";
import { helpUrl } from "@agenteschat/client/lib/server";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { AgentAvatar } from "@/agent/AgentAvatar";
import { useOrg } from "@/providers/org";
import { Button, IconButton, Locked, PressScale, SheetBar, SheetScreen, SkeletonList, Sky, Text, useTheme } from "@/ui";
import { AskButtons, AskDone, AskWaiting } from "../chat/asks";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { openConnectForm, openConnection, openWho } from "../connectors/connect";
import { PluginSheet } from "../connectors/PluginFlow";
import { pluginMarkOf } from "../connectors/plugins";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId, useOrgId } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";
import { openPage } from "./parts";

function Portrait({
  agent,
  angle,
  selected,
  compact,
  choose,
}: {
  agent: PackageCard["agents"][number];
  angle: number;
  selected: boolean;
  compact: boolean;
  choose?: () => void;
}) {
  const { colors, shadows } = useTheme();
  const dealt = useSharedValue(0);
  useEffect(() => {
    dealt.value = withTiming(1, { duration: 420 });
  }, [dealt]);
  const motion = useAnimatedStyle(() => ({
    transform: [
      { translateX: (dealt.value - 1) * angle * 6 },
      { translateY: withTiming(selected ? -6 : 2, { duration: 200 }) },
      { rotate: `${angle * dealt.value}deg` },
    ],
  }));
  const look = {
    color: agent.appearance.color ?? "sky",
    eyes: agent.appearance.eyes ?? "round",
    accessory: agent.appearance.accessory,
  };
  const print = (
    <View style={styles.print}>
      <View style={[styles.art, compact && styles.artSmall]}>
        <Sky color={look.color} surface="raised" depth={1} style={StyleSheet.absoluteFill} />
        <AgentAvatar agent={look} size={compact ? 58 : 78} framed={false} portrait name={agent.name} />
      </View>
      <Text variant="cardTitle" style={styles.name}>
        {agent.name}
      </Text>
    </View>
  );
  return (
    <Animated.View
      style={[
        styles.portrait,
        { backgroundColor: colors.raised, boxShadow: selected ? shadows.e3 : shadows.e2, zIndex: selected ? 1 : 0 },
        motion,
      ]}
    >
      {choose ? (
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={agent.name}
          accessibilityState={{ selected }}
          fill={false}
          style={styles.control}
          onPress={choose}
        >
          {print}
        </PressScale>
      ) : (
        print
      )}
    </Animated.View>
  );
}

function PackagePortraits({ agents }: Pick<PackageCard, "agents">) {
  const { t } = useTranslation();
  const [active, setActive] = useState(0);
  const current = agents[active];
  if (!current) return null;
  const { cards, previous, next } = packageFan(agents.length, active);
  const many = agents.length > 1;
  const paged = agents.length > cards.length;
  const bio = (
    <View accessibilityLiveRegion="polite" style={paged ? undefined : styles.label}>
      <Text variant="subhead" style={styles.center}>
        {[current.role, `@${current.handle}`].filter(Boolean).join(" · ")}
      </Text>
      {current.skills.length > 0 && (
        <Text variant="footnote" style={styles.center}>
          {current.skills.join(" · ")}
        </Text>
      )}
    </View>
  );
  return (
    <View>
      <View style={styles.hand}>
        {cards.map(({ index, angle, selected }) => {
          const agent = agents[index];
          return agent ? (
            <Portrait
              key={agent.handle}
              agent={agent}
              compact={cards.length > 2}
              angle={angle}
              selected={selected}
              choose={many ? () => setActive(index) : undefined}
            />
          ) : null;
        })}
      </View>
      {paged && bio}
      <View style={styles.row}>
        {many && <IconButton icon="left" label={t("look.previous")} onPress={() => setActive(previous)} />}
        {paged ? (
          <Text variant="footnote" tone="muted">
            {active + 1} / {agents.length}
          </Text>
        ) : (
          bio
        )}
        {many && <IconButton icon="right" label={t("look.next")} onPress={() => setActive(next)} />}
      </View>
    </View>
  );
}

function PackageGuide() {
  const { t, i18n } = useTranslation();
  return (
    <Button
      variant="text"
      wide
      label={t("agentPackage.how")}
      onPress={() => openPage(helpUrl("agent-packages", i18n.language, "skill"))}
    />
  );
}

function ReviewSheet({ messageId, card }: { messageId: string; card: PackageCard }) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const details = usePackageReview(useOrgId(), messageId, true);
  const { counts } = packageWords(t, card);
  return (
    <SheetScreen>
      <SheetBar inset title={card.name} onClose={sheet.back} />
      {details.isError ? (
        <LoadFailed onRetry={() => void details.refetch()} />
      ) : !details.data ? (
        <SkeletonList rows={4} />
      ) : (
        <View style={styles.sections}>
          {packageSections(t, i18n.language, details.data).map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the package review is immutable and its section titles may repeat
            <View key={`${index}-${row.title}`} style={styles.copy}>
              <Text variant="title3">{row.title}</Text>
              {row.text ? <Text selectable>{row.text}</Text> : null}
            </View>
          ))}
          {counts.length > 0 && (
            <Text variant="footnote" tone="muted">
              {counts.map(({ label, total }) => `${label} ${total}`).join(" · ")}
            </Text>
          )}
          <PackageGuide />
        </View>
      )}
    </SheetScreen>
  );
}

function PackageApps({ card, message }: { card: PackageCard; message: Message }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const orgId = useOrgId();
  const userId = useMeId();
  const { installed, rows, ready, pending, error, retry } = usePackageMcps(t, orgId, userId ?? "", card);
  const [all, setAll] = useState(false);
  const select = ({ item, remote, url, ids }: PackageMcpRow) => {
    if (item?.needsReconnect || item?.toolsError) openConnection(item.id);
    else if (item) openWho(item.id);
    else
      openConnectForm({
        def: remote,
        personal: true,
        initialAgentIds: ids,
        mcpUrl: remote ? undefined : url,
        packagePath: messagePath(orgId, message),
      });
  };
  return (
    <View style={styles.fields}>
      <View style={styles.copy}>
        <View style={styles.appHeader}>
          <Text variant="cardTitle">{t("agentPackage.apps")}</Text>
          {installed && !pending && !error ? (
            <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
              {t("agentPackage.progress", { ready, total: rows.length })}
            </Text>
          ) : null}
        </View>
      </View>
      {error ? (
        <LoadFailed onRetry={() => void retry()} />
      ) : pending ? (
        <SkeletonList rows={Math.min(rows.length, 3)} />
      ) : (
        <>
          {(all ? rows : rows.slice(0, 3)).map((row) => (
            <View key={row.url} style={[styles.app, { backgroundColor: colors.grouped }]}>
              <View style={styles.appTop}>
                <ConnectorIcon def={row.def ?? MCP_ICON} label={row.label} size={36} check={row.ready} />
                <View style={styles.label}>
                  <View style={styles.appName}>
                    <Text variant="cardTitle">{row.label}</Text>
                    <Text variant="footnote" tone="muted">
                      {row.handles}
                    </Text>
                  </View>
                  <Text variant="footnote">{row.request.why}</Text>
                </View>
              </View>
              {installed &&
                (row.action ? (
                  <Button
                    variant={row.ready ? "text" : "secondary"}
                    wide
                    size="card"
                    label={row.action}
                    onPress={() => select(row)}
                  />
                ) : (
                  <Text variant="footnote" tone="muted">
                    {t("agentPackage.unavailable")}
                  </Text>
                ))}
            </View>
          ))}
          {rows.length > 3 && (
            <Button
              variant="text"
              wide
              label={all ? t("agentPackage.fewer") : t("agentPackage.showApps", { total: rows.length })}
              onPress={() => setAll(!all)}
            />
          )}
        </>
      )}
    </View>
  );
}

/**
 * The plugins the package asked for (ADR 0301, addendum of 2026-12-15), as its MCP connections above: each on its agent,
 * installed by the sender once the package is in, in the plugin's own sheet opened from Lodi's card.
 */
function PackagePlugins({ card, message }: { card: PackageCard; message: Message }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { orgId, org } = useOrg();
  const userId = useMeId();
  const sheet = useSheet();
  const { installed, rows, ready, pending, error, retry } = usePackagePlugins(
    t,
    orgId,
    userId ?? "",
    card,
    can(org, "manage_connectors"),
  );
  const select = ({ plugin, agentId, installId }: PackagePluginRow) =>
    agentId &&
    sheet.open(<PluginSheet plugin={plugin} agentId={agentId} installId={installId} fromPackage={message.id} />);
  // What a press also does, while one with a program waits for it.
  const runsCode = rows.some((row) => row.action && !row.ready && row.recipe?.program);
  return (
    <View style={styles.fields}>
      <View style={styles.appHeader}>
        <Text variant="cardTitle">{t("plugins.settings.title")}</Text>
        {installed && !pending && !error ? (
          <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
            {t("agentPackage.progress", { ready, total: rows.length })}
          </Text>
        ) : null}
      </View>
      {error ? (
        <LoadFailed onRetry={() => void retry()} />
      ) : pending ? (
        <SkeletonList rows={Math.min(card.plugins?.length ?? 1, 3)} />
      ) : (
        <>
          {rows.map((row) => (
            <View key={row.key} style={[styles.app, { backgroundColor: colors.grouped }]}>
              <View style={styles.appTop}>
                <ConnectorIcon
                  def={row.recipe ? pluginMarkOf(row.recipe) : MCP_ICON}
                  label={row.label}
                  size={36}
                  check={row.ready}
                />
                <View style={styles.label}>
                  <View style={styles.appName}>
                    <Text variant="cardTitle">{row.label}</Text>
                    <Text variant="footnote" tone="muted">
                      {row.handle}
                    </Text>
                  </View>
                  <Text variant="footnote">{row.request.why}</Text>
                </View>
              </View>
              {row.action ? (
                <Button
                  variant={row.ready ? "text" : "secondary"}
                  wide
                  size="card"
                  label={row.action}
                  onPress={() => select(row)}
                />
              ) : row.note ? (
                <Text variant="footnote" tone="muted">
                  {row.note}
                </Text>
              ) : null}
            </View>
          ))}
          {runsCode ? (
            <Text variant="footnote" tone="muted">
              {t("agentPackage.pluginsRunCode")}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

export function AgentPackageCard({ message, card }: { message: Message; card: PackageCard }) {
  const messageId = message.id;
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const mine = card.forUserId === useMeId();
  const decide = useDecidePackage(useOrgId(), messageId, card.digest);
  const { notes, end } = packageWords(t, card);
  if (end)
    return (
      <View style={styles.fields}>
        <AskDone
          done={card.state === "installed"}
          words={end}
          more={
            card.state === "installed"
              ? { label: card.name, card: true, content: <PackagePortraits agents={card.agents} /> }
              : null
          }
        />
        {mine && card.state === "installed" && !!card.mcps?.length && <PackageApps card={card} message={message} />}
        {mine && card.state === "installed" && !!card.plugins?.length && (
          <PackagePlugins card={card} message={message} />
        )}
        {mine && card.state === "invalid" && <PackageGuide />}
      </View>
    );
  return (
    <AskWaiting
      forMe={mine}
      mark="agent"
      words={card.name}
      below={
        <View style={styles.fields}>
          {card.description ? <Text>{card.description}</Text> : null}
          <PackagePortraits agents={card.agents} />
          {!!card.mcps?.length && <PackageApps card={card} message={message} />}
          {!!card.plugins?.length && <PackagePlugins card={card} message={message} />}
          {!mine || notes.length > 0 ? (
            <Text variant="footnote" tone="muted">
              {mine ? notes.join(" ") : t("agentPackage.onlySender")}
            </Text>
          ) : null}
          {decide.isError ? <Text tone="danger">{errorText(t, decide.error, i18n.language)}</Text> : null}
          {mine ? (
            <Locked when={decide.isPending} style={styles.fields}>
              <Button
                wide
                wrap
                variant="primary"
                label={t("agentPackage.install")}
                loading={decide.isPending && decide.variables === "install"}
                onPress={() => decide.mutate("install")}
              />
              <AskButtons
                primary={
                  <Button
                    wide
                    wrap
                    size="card"
                    variant="secondary"
                    label={t("agentPackage.review")}
                    onPress={() => sheet.push(<ReviewSheet messageId={messageId} card={card} />)}
                  />
                }
                secondary={
                  <Button
                    wide
                    wrap
                    muted
                    size="card"
                    variant="ghost"
                    label={t("agentPackage.decline")}
                    loading={decide.isPending && decide.variables === "decline"}
                    onPress={() => decide.mutate("decline")}
                  />
                }
              />
            </Locked>
          ) : null}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  fields: { gap: 12 },
  appHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" },
  appName: { flexDirection: "row", alignItems: "baseline", columnGap: 8, flexWrap: "wrap" },
  appTop: { flexDirection: "row", gap: 12, alignItems: "center" },
  app: { padding: 12, gap: 8, borderRadius: 16 },
  hand: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 24,
    paddingHorizontal: 16,
  },
  portrait: { flexBasis: 135, flexShrink: 1, marginHorizontal: -12, borderRadius: 16 },
  control: { borderRadius: 16 },
  print: { padding: 4 },
  art: { height: 96, borderRadius: 12, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  artSmall: { height: 76 },
  name: { paddingHorizontal: 8, paddingTop: 4, paddingBottom: 8, textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  center: { textAlign: "center" },
  label: { flex: 1 },
  copy: { gap: 4 },
  sections: { gap: 24 },
});
