import { type ConnectorDef, useWorkspaceApprovalsLevel } from "@agenteschat/client";
import { brandLook } from "@agenteschat/client/lib/brand-look";
import { type ConnectedItem, personalAllowed } from "@agenteschat/client/lib/connected";
import { availableMaestriComputers } from "@agenteschat/client/lib/maestri-pairing";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useHeaderHeight } from "expo-router/react-navigation";
import type { ReactNode } from "react";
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
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useOrgId } from "../shared/hooks";
import { PushedHeader } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { BrandArt } from "./BrandArt";
import { ConnectorIcon } from "./ConnectorIcon";
import { useGallery, useStoreWords } from "./ConnectorsScreen";
import { openAddress, openConnectForm, openConnection, useConnectNow } from "./connect";
import { connectChoices, connectionOf, galleryTiles, storeDetails } from "./logic";
import { MaestriSheet } from "./MaestriSheet";
import type { CodingTile } from "./plugins";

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
  const def = g.coding.find((app) => app.id === id) ?? g.catalog.data?.connectors.find((d) => d.id === id);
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

type Gallery = ReturnType<typeof useGallery>;

/** All catalog entries have the same cover and sections. Only their connection flows differ. */
function Page({ def, g }: { def: ConnectorDef | CodingTile; g: Gallery }) {
  const { t, i18n } = useTranslation();
  const words = useStoreWords();
  const existing = "provider" in def ? undefined : connectionOf(def, g.tabs.items);
  const level = useWorkspaceApprovalsLevel(useOrgId());
  const facts = storeDetails(t, (key) => i18n.exists(key), def, g.personal, !!existing, level);
  const several = "provider" in def && def.targets.length > 1 ? def : null;
  return (
    <ServiceLayout
      def={def}
      name={words.name(def)}
      line={words.text(def)}
      action={
        "provider" in def ? <CodingActions app={def} g={g} /> : <CatalogActions def={def} existing={existing} g={g} />
      }
    >
      <GroupedList>
        <GroupedRow label={t("connectors.store.howLabel")} value={facts.how} />
        {facts.who ? (
          <GroupedRow
            label={t("connectors.who")}
            {...(g.personal && !("provider" in def) ? { sub: facts.who, subLines: 0 } : { value: facts.who })}
          />
        ) : null}
      </GroupedList>
      {several ? (
        <>
          <GroupedHeader>{t("coding.storeManage")}</GroupedHeader>
          <GroupedList>
            {several.targets.map((target) => (
              <GroupedRow
                key={target.id}
                label={target.name}
                {...(target.reconnect
                  ? { sub: t("connectors.composio.needsReconnect"), subTone: "amber" as const }
                  : {})}
                chevron
                onPress={() => manageCoding(several, g, target.id)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      <GroupedHeader>{t("mobile.connectors.page.canTitle")}</GroupedHeader>
      <GroupedList>
        {facts.can.map((l) => (
          <GroupedRow
            key={l.text}
            label={l.asks && !l.said ? t("mobile.connectors.asks", { text: l.text }) : l.text}
            labelLines={0}
          />
        ))}
      </GroupedList>
      {facts.after ? (
        <>
          <GroupedHeader>{facts.afterTitle ?? t("connectors.store.afterTitle")}</GroupedHeader>
          <GroupedList>
            <GroupedRow label={facts.after} labelLines={0} />
          </GroupedList>
        </>
      ) : null}
      {facts.host ? (
        <>
          <GroupedHeader>{t("mobile.connectors.page.address")}</GroupedHeader>
          <GroupedList>
            <GroupedRow label={facts.host} />
          </GroupedList>
        </>
      ) : null}
    </ServiceLayout>
  );
}

function ConnectButton({ onPress, loading = false }: { onPress: () => void; loading?: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={styles.button}>
      <Button
        variant="primary"
        size="md"
        wide
        label={t("mobile.connectors.connect")}
        loading={loading}
        onPress={onPress}
      />
    </View>
  );
}

function Connected({
  agentIds,
  account,
  reconnect,
  onPress,
}: {
  agentIds: string[];
  account: string | null;
  reconnect: boolean;
  onPress?: () => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const dir = useDirectory();
  const users = agentIds.filter((a) => dir.agentById.has(a));
  return (
    <>
      {reconnect ? (
        <Text variant="small" style={[styles.bold, { color: c.amberInk }]}>
          {t("connectors.composio.needsReconnect")}
        </Text>
      ) : (
        <View style={styles.connected}>
          <Icon name="check" size={15} color={c.ok} />
          <Text variant="small" style={[styles.bold, { color: c.ok }]}>
            {t("mobile.connectors.page.connected")}
          </Text>
        </View>
      )}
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
      ) : account ? (
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {account}
        </Text>
      ) : null}
      {onPress ? (
        <View style={styles.button}>
          <Button variant="secondary" size="md" wide label={t("mobile.connectors.page.open")} onPress={onPress} />
        </View>
      ) : null}
    </>
  );
}

function CatalogActions({ def, g, existing }: { def: ConnectorDef; g: Gallery; existing: ConnectedItem | undefined }) {
  const { t } = useTranslation();
  const { org, tabs, personal, frozen, manages, members } = g;
  const connectNow = useConnectNow();
  if (existing) {
    return (
      <Connected
        agentIds={existing.agentIds}
        account={existing.account}
        reconnect={existing.needsReconnect}
        onPress={() => openConnection(existing.id)}
      />
    );
  }
  if (!galleryTiles([def], tabs.items)[0]?.opens) {
    return (
      <Text variant="small" tone="muted" style={styles.center}>
        {t("common.soon")}
      </Text>
    );
  }
  if (frozen) return null;
  if (!manages && !personalAllowed(def.id)) {
    return (
      <Text variant="small" tone="muted" style={styles.center}>
        {t(modeKey(org, "mobile.connectors.adminsOnly"), { org: org?.name ?? "" })}
      </Text>
    );
  }
  const connect = () => void connectNow.run({ def, personal });
  return (
    <>
      <ConnectButton onPress={connect} loading={connectNow.busy} />
      {connectChoices(def, manages, members > 1) ? (
        <Button
          variant="text"
          size="sm"
          label={t("connectorUse.advanced")}
          disabled={connectNow.busy}
          onPress={() => openConnectForm({ def, personal }, { advanced: true })}
        />
      ) : null}
    </>
  );
}

function manageCoding(app: CodingTile, g: Gallery, id: string) {
  if (app.target === "computer") return g.openComputerApp(app.provider, id);
  return openConnection(id);
}

function CodingActions({ app, g }: { app: CodingTile; g: Gallery }) {
  const { t } = useTranslation();
  const computer = app.target === "computer";
  const pair = () =>
    router.push({ pathname: "/settings/devices/connect", params: { kind: "app", codingApp: app.provider } });
  const { query, add } = {
    t3: { query: g.servers, add: () => openAddress({ codingApp: app.provider }) },
    orca: { query: g.devices, add: pair },
    maestri: {
      query: g.maestri,
      add: () => (availableMaestriComputers(g.maestri.data).length ? g.sheet.open(<MaestriSheet />) : pair()),
    },
  }[app.provider];
  if (query.isLoading) return <SkeletonList rows={1} />;
  if (query.isError && !query.data) return <LoadFailed onRetry={() => void query.refetch()} size="panel" />;
  const canAdd = !g.frozen && (computer ? g.pair : g.manages && !g.personal);
  if (!app.targets.length) {
    return (
      <>
        {canAdd ? <ConnectButton onPress={add} /> : null}
        {computer && g.devices.data?.devices.length ? (
          <Button
            variant="text"
            size="sm"
            label={t("coding.storeDevices")}
            onPress={() => router.push("/settings/devices")}
          />
        ) : null}
      </>
    );
  }
  const only = app.targets.length === 1 ? app.targets[0] : undefined;
  const users = computer
    ? []
    : g.tabs.items
        .filter((item) => app.targets.some((target) => target.id === item.id))
        .flatMap((item) => item.agentIds);
  return (
    <>
      <Connected
        agentIds={[...new Set(users)]}
        account={only?.name ?? null}
        reconnect={!app.connected}
        {...(only ? { onPress: () => manageCoding(app, g, only.id) } : {})}
      />
      {canAdd ? (
        <Button
          variant="text"
          size="sm"
          label={t(computer ? "devices.connectComputer" : "connectors.detail.addAccount")}
          onPress={add}
        />
      ) : null}
    </>
  );
}

function ServiceLayout({
  def,
  name,
  line,
  action,
  children,
}: {
  def: ConnectorDef | CodingTile;
  name: string;
  line: string;
  action: ReactNode;
  children: ReactNode;
}) {
  const { colors: c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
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
            <View style={styles.act}>{action}</View>
          </View>
        </View>

        <View style={styles.groups}>{children}</View>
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
