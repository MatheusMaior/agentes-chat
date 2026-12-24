import { useMembers } from "@agenteschat/client";
import { brandLook } from "@agenteschat/client/lib/brand-look";
import { isServerUrl } from "@agenteschat/client/lib/custom-tools";
import { errorCode } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  BLANK_HEADER,
  connectsWithoutKey,
  type HeaderRefused,
  type HeaderRow,
  headerRefused,
  headersToSend,
} from "@agenteschat/client/lib/request-headers";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  Button,
  fieldText,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  Locked,
  ProviderLogo,
  Segmented,
  Text,
  useTheme,
} from "@/ui";
import { CoverBarBackdrop, CoverParallax, useCoverScroll } from "@/ui/cover";
import { codingAddress } from "../coding/logic";
import { NEXT_FIELD } from "../settings/parts";
import { useOrgId } from "../shared/hooks";
import { BottomBar, errorHaptic, goBack, PushedHeader } from "../shared/parts";
import { BrandArt } from "./BrandArt";
import { KeyField } from "./ConnectForm";
import { ConnectorIcon } from "./ConnectorIcon";
import { type ConnectEnd, type NeedsKey, useConnectActions } from "./connect";
import { MCP_MARK, needsKeyText } from "./logic";
import { OwnClient } from "./OwnClient";
import { Problem } from "./Problem";
import { RequestHeaders } from "./RequestHeaders";
import { MARK_SHADOW } from "./ServicePage";

/** The art behind the bar and the plug, going into the page under it. */
const SKY = 300;
/** The plug over its art, as a service's mark on its page. */
const MARK = 100;
/** The plug's mark and its art's colors. */
const PLUG = { iconUrl: MCP_MARK, brandColor: null };

/** How the screen signs in: the server's page when it has one, a key, or the workspace's own OAuth app. */
type Way = "auto" | "key" | "own";

/** A server's host, its name until it says its own ("mcp.example.com"). */
const hostOf = (url: string) => url.replace(/^https?:\/\//i, "").split("/")[0] ?? "";

/**
 * "Conectar pelo endereço" (ADR 0016 addendum of 2026-12-10), as a service's page: the plug over its art, what it
 * does in a line, the address and "Conectar", which goes to the server's page when it has one. What is optional
 * waits under "Configurações avançadas": the name (the server's when left empty), for whom (who may choose), how to
 * sign in (the page, a key, or the workspace's own OAuth app for who manages connectors) with only that way's fields,
 * and the request headers sent with it (ADR 0186). A server that answers it needs a key turns the screen into its key:
 * its host as the title, saying so.
 */
export function AddressScreen({
  initialUrl,
  personal,
  codingApp,
}: {
  initialUrl: string;
  personal: boolean;
  codingApp?: string | undefined;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { colors: c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { y, onScroll } = useCoverScroll();
  const orgId = useOrgId();
  const members = useMembers(orgId).data?.length ?? 0;
  const actions = useConnectActions();
  const admin = can(org, "manage_connectors");
  const app = codingAddress(codingApp, initialUrl, admin && !personal);
  const [url, setUrl] = useState(initialUrl);
  const [label, setLabel] = useState("");
  const [mine, setMine] = useState(personal || !admin);
  const [way, setWay] = useState<Way>("auto");
  const [key, setKey] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [needs, setNeeds] = useState<NeedsKey | null>(null);
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>([BLANK_HEADER]);
  const [headersOpen, setHeadersOpen] = useState(false);
  const [refused, setRefused] = useState<HeaderRefused | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Its vendor keeps services like agentes.chat out (`connector.closed_to_gateways`): no way to sign in to offer. */
  const [closed, setClosed] = useState(false);
  const address = url.trim();
  const host = hostOf(address);
  // Coding uses a team connection. The generic address form also offers a personal one.
  const forWhom = !app && admin && members > 1;
  const own = !app && (mine || !admin);
  const headers = headersToSend(headerRows, false);
  const sendsHeaders = (headers?.length ?? 0) > 0;
  // Asked for a key, the server's page is no way in any more.
  const ways: Way[] = [...(needs ? [] : (["auto"] as const)), "key", ...(admin ? (["own"] as const) : [])];
  const busy = actions.busy;
  const asksKey = needs !== null && needs.reason !== "not_approved";
  const field = [fieldText("callout"), styles.input, { color: c.ink }];

  const oops = (text: string) => {
    errorHaptic();
    setError(text);
  };
  const ended = (end: ConnectEnd) => {
    if (end.kind === "done") return goBack();
    if (end.kind === "closed") return;
    if (end.kind === "needsKey") {
      setNeeds(end.needs);
      // Refused for want of approval, an admin's own app is the way in; anyone else gets the key.
      const ownWay = end.needs.reason === "not_approved" && admin;
      setWay(ownWay ? "own" : "key");
      if (ownWay || sendsHeaders) setAdvanced(true);
      // "Check their values": the headers it sent are in sight.
      if (sendsHeaders) setHeadersOpen(true);
      if (end.needs.reason === "not_approved") oops(needsKeyText(t, end.needs, host, sendsHeaders, ownWay));
      return;
    }
    if (errorCode(end.error) === "connector.closed_to_gateways") {
      setClosed(true);
      setAdvanced(false);
      return oops(end.text);
    }
    const refusal = headerRefused(headerRows, headers, end.error);
    if (!refusal) return oops(end.text);
    errorHaptic();
    setAdvanced(true);
    setHeadersOpen(true);
    setRefused(refusal);
  };
  const submit = async () => {
    if (!isServerUrl(address)) return oops(t("mobile.connectors.addressInvalid"));
    setError(null);
    setRefused(null);
    const typed = way === "key" && !(connectsWithoutKey(headers, []) && key.trim() === "");
    if (typed && key.trim().length < 8) return oops(t("mobile.connectors.keyShort"));
    const name = label.trim() || undefined;
    ended(
      await actions.byAddress({
        serverUrl: address,
        name: host,
        label: name,
        ...(typed ? { apiKey: key.trim() } : {}),
        headers,
        own,
      }),
    );
  };

  const keyRows = (
    <>
      <GroupedList>
        <KeyField
          value={key}
          onChange={setKey}
          label={t("mobile.connectors.keyLabel", { name: host })}
          placeholder={t("mobile.connectors.keyLabel", { name: host })}
          onSubmit={() => void submit()}
        />
      </GroupedList>
    </>
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.grouped }]}>
      {/* The clear bar over the art: the system's back alone. */}
      <PushedHeader title="" plate solid={false} grouped />
      <KeyboardAvoidingView behavior="padding" automaticOffset={Platform.OS === "android"} style={styles.fill}>
        <Animated.ScrollView
          style={styles.fill}
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentInsetAdjustmentBehavior="never"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.page}
        >
          <View>
            <CoverParallax y={y} style={styles.sky}>
              <BrandArt
                look={brandLook(PLUG.iconUrl, PLUG.brandColor)}
                template="pattern"
                surface={c.grouped}
                dark={scheme === "dark"}
                words="down"
              />
            </CoverParallax>
            <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
              <View style={[styles.mark, !app && { boxShadow: MARK_SHADOW }]}>
                {app ? (
                  <ProviderLogo id={app.id} size="hero" />
                ) : (
                  <ConnectorIcon def={PLUG} label={host || "+"} size={MARK} />
                )}
              </View>
              <Text variant="display2" style={styles.center} numberOfLines={2}>
                {asksKey && host
                  ? host
                  : app
                    ? t("connectFlow.connectTitle", { name: app.label })
                    : t("connectorUse.byAddress.title")}
              </Text>
              <Text variant="small" tone="muted" style={styles.center} numberOfLines={app ? 0 : 3}>
                {asksKey ? t("connectorUse.asksKey", { host }) : t(app?.setup ?? "connectorUse.byAddress.text")}
              </Text>
            </View>
          </View>

          <Locked when={busy} style={styles.groups}>
            {error ? (
              <View style={styles.problem}>
                <Problem key={error} text={error} />
              </View>
            ) : null}
            <GroupedList>
              <GroupedField label={t("mobile.connectors.addressLabel")}>
                <TextInput
                  value={url}
                  onChangeText={(v) => {
                    setUrl(v);
                    setError(null);
                    // Another address is another server: what the last one answered no longer holds.
                    setNeeds(null);
                    setClosed(false);
                    if (way === "key" && !advanced) setWay("auto");
                  }}
                  placeholder="https://"
                  placeholderTextColor={c.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  // An address handed in (the search's, a card's) waits on Conectar, the keyboard down.
                  autoFocus={!isServerUrl(initialUrl)}
                  keyboardType="url"
                  returnKeyType="go"
                  onSubmitEditing={() => void submit()}
                  accessibilityLabel={t("mobile.connectors.addressLabel")}
                  style={field}
                />
              </GroupedField>
            </GroupedList>
            {app ? <GroupedFooter>{t(app.access)}</GroupedFooter> : null}
            {/* Asked for a key (or refused its page to whoever can't bring the workspace's own app), the key is in
                sight at once, under the address. */}
            {needs && way === "key" && !advanced ? keyRows : null}
            {closed ? null : (
              <View style={styles.more}>
                <Button
                  variant="text"
                  size="sm"
                  label={advanced ? t("connectorUse.advancedHide") : t("connectorUse.advanced")}
                  onPress={() => setAdvanced(!advanced)}
                />
              </View>
            )}
            {advanced ? (
              <>
                <GroupedHeader>{t("connectFlow.name")}</GroupedHeader>
                <GroupedList>
                  <GroupedField label={t("connectFlow.name")}>
                    <TextInput
                      value={label}
                      onChangeText={setLabel}
                      placeholder={host || undefined}
                      placeholderTextColor={c.faint}
                      maxLength={80}
                      accessibilityLabel={t("connectFlow.name")}
                      style={field}
                      {...NEXT_FIELD}
                    />
                  </GroupedField>
                </GroupedList>
                <GroupedFooter>{t("connectorUse.nameFromServer")}</GroupedFooter>
                {forWhom ? (
                  <>
                    <GroupedHeader>{t("connectors.personal.forWhom")}</GroupedHeader>
                    <Segmented
                      wide
                      items={[
                        { key: "team", label: t(modeKey(org, "vault.tab.team")) },
                        { key: "me", label: t("connectorUse.forMe") },
                      ]}
                      value={mine ? "me" : "team"}
                      onChange={(k) => setMine(k === "me")}
                    />
                  </>
                ) : null}
                <GroupedHeader>{t("connectorUse.howIn")}</GroupedHeader>
                <Segmented
                  wide
                  items={ways.map((w) => ({ key: w, label: t(`connectorUse.how.${w}`) }))}
                  value={way}
                  onChange={(k) => {
                    setError(null);
                    setWay(k as Way);
                  }}
                />
                {way === "key" ? keyRows : null}
                {way === "own" ? (
                  isServerUrl(address) ? (
                    <View style={styles.problem}>
                      <OwnClient serverUrl={address} guide={null} busy={busy} onSaved={() => void submit()} />
                    </View>
                  ) : (
                    <GroupedFooter>{t("mobile.connectors.addressInvalid")}</GroupedFooter>
                  )
                ) : null}
                <View style={styles.problem}>
                  <RequestHeaders
                    rows={headerRows}
                    saved={[]}
                    dropSaved={false}
                    open={headersOpen}
                    refused={refused}
                    unreadable={null}
                    onOpen={setHeadersOpen}
                    onChange={(rows) => {
                      setHeaderRows(rows);
                      setRefused(null);
                    }}
                  />
                </View>
              </>
            ) : null}
          </Locked>
        </Animated.ScrollView>
        {way === "own" || closed ? null : (
          <BottomBar bottom={insets.bottom} ridesKeyboard>
            {/* Off until there is an address to connect to, as every form's main action with nothing typed. */}
            <Button
              variant="primary"
              wide
              label={t("mobile.connectors.connect")}
              disabled={!address}
              loading={busy}
              onPress={() => void submit()}
            />
          </BottomBar>
        )}
      </KeyboardAvoidingView>
      <CoverBarBackdrop y={y} from={SKY - headerHeight - 24} to={SKY - headerHeight} height={headerHeight} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { paddingBottom: 24 },
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: SKY },
  hero: { alignItems: "center", gap: 4, paddingHorizontal: 16, paddingBottom: 16 },
  mark: { marginBottom: 8, borderRadius: Math.round(MARK * 0.3) },
  center: { textAlign: "center" },
  // The grouped lists at the screen's sides, under the art.
  groups: { paddingHorizontal: 16 },
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
  // What isn't a grouped list (what went wrong, the headers, the own app's fields) keeps the lists' rhythm.
  problem: { paddingTop: 16 },
  // Its words where the groups' headers and footers start, 16 in from the cards.
  more: { alignItems: "flex-start", paddingTop: 8, paddingHorizontal: 16 },
});
