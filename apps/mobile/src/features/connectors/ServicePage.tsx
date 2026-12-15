import type { ConnectorDef } from "@agenteschat/client";
import { brandLook } from "@agenteschat/client/lib/brand-look";
import { personalAllowed } from "@agenteschat/client/lib/connected";
import { connectorDescription, connectorName, scopeText } from "@agenteschat/client/lib/scopes";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  EmptyState,
  FacePile,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { CoverBarBackdrop, CoverParallax, useCoverScroll } from "@/ui/cover";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { PushedHeader } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { BrandArt } from "./BrandArt";
import { ConnectorIcon } from "./ConnectorIcon";
import { useGallery } from "./ConnectorsScreen";
import { openConnectForm, openConnection, useConnectNow } from "./connect";
import { capabilityLines, connectChoices, connectionOf, galleryTiles, serviceFacts } from "./logic";

/** The page's brand art, behind the bar and the mark, going into the page under it. */
const SKY = 300;
/** The service's mark over its art. */
const MARK = 100;

/**
 * A service of the catalog on a page of its own, pushed from its row in Conectores (or a category's, a search's, its
 * page's "Mais em …"): its mark in the middle of its brand's art (its mark in tilted rows, a brand color each, as the
 * web's service dialog), its name and what it is, then Conectar across the page, which goes straight to its sign-in
 * page, asking nothing (ADR 0016 addendum of 2026-12-10: a screen comes first only for a key), and, where there is
 * something to choose, "Configurações avançadas" under it (for whom, how to sign in). Under it what agents do with
 * it (what always asks said in its line) and the address it connects to.
 * Connected, the page says so, who uses it, and opens the connection's own screen. Whoever can't connect it reads who
 * does. Only what the catalog says: a vendor's server shows its tools once connected, so the page says they come then.
 */
export function ServicePage({ id, personal }: { id: string; personal: boolean }) {
  return (
    <SheetHostProvider>
      <Service id={id} personal={personal} />
    </SheetHostProvider>
  );
}

function Service({ id, personal: fromPersonal }: { id: string; personal: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const g = useGallery(fromPersonal ? "personal" : "team");
  const def = g.catalog.data?.connectors.find((d) => d.id === id);
  if (!def)
    return (
      <View style={[styles.fill, { backgroundColor: colors.grouped }]}>
        <PushedHeader title="" grouped />
        {g.catalog.isLoading ? (
          <SkeletonList rows={4} />
        ) : g.catalog.isError ? (
          <LoadFailed onRetry={() => void g.catalog.refetch()} />
        ) : (
          <EmptyState size="inline" title={t("mobile.connectors.page.missing")} />
        )}
      </View>
    );
  return <Page def={def} g={g} />;
}

function Page({ def, g }: { def: ConnectorDef; g: ReturnType<typeof useGallery> }) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const { org, tabs, personal, frozen, manages, members } = g;
  const connectNow = useConnectNow();
  const name = connectorName(t, def);
  const line = connectorDescription(t, def);
  const existing = connectionOf(def, tabs.items);
  const opens = galleryTiles([def], tabs.items)[0]?.opens ?? false;
  // As connecting assumes: the team's for who manages connectors, one's own for anyone.
  const mayConnect = !frozen && (manages || personalAllowed(def.id));
  const facts = serviceFacts(def);
  const tr = t as unknown as (key: string) => string;
  const caps = capabilityLines(
    tr,
    (k) => i18n.exists(k),
    def,
    (s) => scopeText(t, s).label,
  );
  // A vendor's server says nothing of its tools until it is connected: how they are handled then.
  const lines =
    caps.length > 0
      ? caps
      : [
          { text: t("connectors.otherSteps.2"), asks: false, said: true },
          { text: t("connectors.otherSteps.ask"), asks: true, said: true },
        ];
  const users = (existing?.agentIds ?? []).filter((a) => dir.agentById.has(a));
  const connect = () => void connectNow.run({ def, personal });
  const choices = connectChoices(def, manages, members > 1);
  // The art moves with the page as every cover does: slower as it scrolls up, stretched into a pull down (never a
  // still band that leaves the page's gray above it). Once the art has gone from under the bar, the bar becomes its
  // own: the system draws that on iOS 26, the page elsewhere (`CoverBarBackdrop`), as on You and an agent's page.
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
              look={brandLook(def.iconUrl, def.brandColor)}
              template="pattern"
              surface={c.grouped}
              dark={scheme === "dark"}
              words="down"
            />
          </CoverParallax>
          <View style={[styles.hero, { paddingTop: insets.top + 58 }]}>
            <View style={[styles.mark, { boxShadow: MARK_SHADOW }]}>
              <ConnectorIcon def={def} label={name} size={MARK} />
            </View>
            <Text variant="display2" style={styles.center} numberOfLines={2}>
              {name}
            </Text>
            <Text variant="small" tone="muted" style={styles.center} numberOfLines={3}>
              {line}
            </Text>
            <View style={styles.act}>
              {existing ? (
                <>
                  <View style={styles.connected}>
                    <Icon name="check" size={15} color={c.ok} />
                    <Text variant="small" style={[styles.bold, { color: c.ok }]}>
                      {t("mobile.connectors.page.connected")}
                    </Text>
                  </View>
                  {users.length > 0 ? (
                    <View style={styles.users}>
                      <FacePile size={18} ground={c.grouped}>
                        {users.slice(0, 3).map((a) => (
                          <AgentFace key={a} agentId={a} size={18} live={false} />
                        ))}
                      </FacePile>
                      <Text variant="footnote" tone="muted" numberOfLines={1}>
                        {t("mobile.connectors.usedBy", {
                          count: users.length,
                          names: users.map((a) => dir.agentById.get(a)?.name ?? "").join(", "),
                        })}
                      </Text>
                    </View>
                  ) : existing.account ? (
                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                      {existing.account}
                    </Text>
                  ) : null}
                  <View style={styles.button}>
                    <Button
                      variant="secondary"
                      size="md"
                      wide
                      label={t("mobile.connectors.page.open")}
                      onPress={() => openConnection(existing.id)}
                    />
                  </View>
                </>
              ) : !opens ? (
                <Text variant="small" tone="muted" style={styles.center}>
                  {t("mobile.connectors.soon")}
                </Text>
              ) : mayConnect ? (
                <>
                  <View style={styles.button}>
                    <Button
                      variant="primary"
                      size="md"
                      wide
                      label={t("mobile.connectors.connect")}
                      loading={connectNow.busy}
                      onPress={connect}
                    />
                  </View>
                  {choices ? (
                    <Button
                      variant="text"
                      size="sm"
                      label={t("connectorUse.advanced")}
                      disabled={connectNow.busy}
                      onPress={() => openConnectForm({ def, personal }, { advanced: true })}
                    />
                  ) : null}
                </>
              ) : frozen ? null : (
                <Text variant="small" tone="muted" style={styles.center}>
                  {/* A personal workspace's are whoever runs it, never "an admin of Personal" (ADR 0159). */}
                  {t(modeKey(org, "mobile.connectors.adminsOnly"), { org: org?.name ?? "" })}
                </Text>
              )}
            </View>
          </View>
        </View>

        {/* Every section under the grouped lists' own header, one hierarchy down the page. What agents do with it as
            plain rows; what always asks for approval says so in its words. */}
        <View style={styles.groups}>
          {lines.length > 0 ? (
            <>
              <GroupedHeader>{t("mobile.connectors.page.canTitle")}</GroupedHeader>
              <GroupedList>
                {lines.map((l) => (
                  <GroupedRow
                    key={l.text}
                    label={l.asks && !l.said ? t("mobile.connectors.asks", { text: l.text }) : l.text}
                    labelLines={0}
                  />
                ))}
              </GroupedList>
            </>
          ) : null}
          {/* Where it connects: one row, the address its value. */}
          {facts.host ? (
            <>
              <GroupedHeader>{t("mobile.connectors.page.address")}</GroupedHeader>
              <GroupedList>
                <GroupedRow label={facts.host} />
              </GroupedList>
            </>
          ) : null}
        </View>
      </Animated.ScrollView>
      <CoverBarBackdrop y={y} from={SKY - headerHeight - 24} to={SKY - headerHeight} height={headerHeight} />
    </View>
  );
}

/** The mark lifted off its art: a hairline and a soft shadow under it. */
export const MARK_SHADOW = "0 0 0 0.5px rgba(0,0,0,0.08), 0 8px 22px -10px rgba(0,0,0,0.4)";

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: SKY },
  hero: { alignItems: "center", gap: 2, paddingHorizontal: 16, paddingBottom: 18 },
  mark: { marginBottom: 10, borderRadius: Math.round(MARK * 0.3) },
  center: { textAlign: "center" },
  act: { alignSelf: "stretch", alignItems: "center", gap: 4, marginTop: 14 },
  button: { alignSelf: "stretch", marginTop: 8 },
  connected: { flexDirection: "row", alignItems: "center", gap: 5 },
  users: { flexDirection: "row", alignItems: "center", gap: 6 },
  bold: { fontWeight: "600" },
  // The grouped lists at the screen's sides, under the hero.
  groups: { paddingHorizontal: 16, paddingTop: 10 },
});
