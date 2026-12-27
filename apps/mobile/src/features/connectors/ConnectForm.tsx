import {
  type ConnectorDef,
  useCatalog,
  useConnections,
  useCustomServers,
  useGitHubApp,
  useMembers,
} from "@agenteschat/client";
import { brandLook } from "@agenteschat/client/lib/brand-look";
import { composioConnectText } from "@agenteschat/client/lib/composio";
import { connectedItems, itemName, personalAllowed } from "@agenteschat/client/lib/connected";
import { MCP_ICON, signInUnreachable } from "@agenteschat/client/lib/connector-use";
import {
  isGitHostAddress,
  KEY_GUIDES,
  type KeyGuideId,
  keyGuideOf,
  keyPageOf,
  ownServerUrl,
  sameServer,
} from "@agenteschat/client/lib/custom-tools";
import { can } from "@agenteschat/client/lib/permissions";
import {
  BLANK_HEADER,
  connectsWithoutKey,
  type HeaderRefused,
  type HeaderRow,
  headerRefused,
  headersToSend,
  savedHeadersUnreadable,
} from "@agenteschat/client/lib/request-headers";
import { connectorBrand, connectorName } from "@agenteschat/client/lib/scopes";
import { siteHost } from "@agenteschat/client/lib/secret-requests";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  CARD_PAD,
  CodeWords,
  EmptyState,
  FacePile,
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Segmented,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { NEXT_FIELD, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { errorHaptic, goBack } from "../shared/parts";
import { BrandArt } from "./BrandArt";
import { ConnectorIcon } from "./ConnectorIcon";
import { type ConnectEnd, type NeedsKey, useConnectActions } from "./connect";
import {
  type ConnectTarget,
  connectHow,
  connectsAsOwn,
  connectsByAddress,
  connectsViaComposio,
  isHttpsUrl,
  needsKeyText,
} from "./logic";
import { connectorsHref } from "./nav";
import { OwnClient } from "./OwnClient";
import { Problem } from "./Problem";
import { RequestHeaders } from "./RequestHeaders";
import { MARK_SHADOW } from "./ServicePage";

/** The route's params: what to connect (`def`, or the account `id` with its `mode`) and what to say first. */
export interface ConnectFormParams {
  def?: string;
  initialAgentIds?: string;
  packagePath?: string;
  mcpUrl?: string;
  id?: string;
  mode?: string;
  account?: string;
  personal?: string;
  /** A server answered it needs a key: `not_approved` (only apps it approved), or `key`. */
  why?: string;
  detail?: string;
  /** "unreachable": the server would let in this server's CIMD document, but `PUBLIC_URL` isn't public https. */
  cimd?: string;
  problem?: string;
  /** "1": opened for its advanced settings. */
  advanced?: string;
}

/**
 * What connecting can't assume, on a screen of its own pushed over where "Conectar" was (ADR 0016 addendum of
 * 2026-12-10): a key, for a service with no sign-in page here, an account that signed in with one, or a server that
 * answered it needs one; X's consent before agents post for the person; the workspace's own OAuth app for a server
 * that lets in only apps it approved. Its fields only, the rest assumed as everywhere else and changed under
 * "Configurações avançadas" (for whom, how to sign in, the request headers), which the service's page opens it on;
 * GitHub's app or an account where this server has the app. "Conectar" docked under it.
 */
export function ConnectFormScreen({ params }: { params: ConnectFormParams }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const catalog = useCatalog();
  const connections = useConnections(orgId);
  const servers = useCustomServers(orgId);
  const directory = useDirectory();
  const userId = useMeId();
  const initialAgentIds = params.initialAgentIds?.split(",");
  const items = connectedItems(connections.data ?? [], servers.data ?? [], catalog.data?.connectors ?? []);
  const item = params.id ? items.find((i) => i.id === params.id) : undefined;
  const def = params.def ? (catalog.data?.connectors.find((d) => d.id === params.def) ?? null) : (item?.def ?? null);
  const lists = connections.isPending || servers.isPending;
  const waiting = catalog.isPending || (params.id !== undefined && !item && lists);
  const failed = catalog.isError || connections.isError || servers.isError;
  const invalidPackage =
    initialAgentIds &&
    (params.id ||
      params.mode ||
      !userId ||
      initialAgentIds.length > 20 ||
      (def ? def.kind !== "remote_mcp" || !def.available : !params.mcpUrl || !isHttpsUrl(params.mcpUrl)) ||
      initialAgentIds.some((id) => directory.agentById.get(id)?.ownerUserId !== userId));
  const missing = invalidPackage || (params.id ? !item : params.def ? !def : false);
  if (waiting || missing) {
    return (
      <SettingsPage title={t("mobile.connectors.connect")}>
        {waiting ? (
          <SkeletonList rows={2} />
        ) : failed ? (
          <LoadFailed onRetry={() => void Promise.all([catalog.refetch(), connections.refetch(), servers.refetch()])} />
        ) : (
          <EmptyState size="inline" title={t("common.gone")} />
        )}
      </SettingsPage>
    );
  }
  const mode = params.mode === "add" || params.mode === "reconnect" ? params.mode : undefined;
  const needs: NeedsKey | null = params.why
    ? {
        status: "needs_key",
        ...(params.why === "not_approved" ? { reason: "not_approved" as const } : {}),
        ...(params.detail ? { detail: params.detail } : {}),
        ...(params.cimd === "unreachable" ? { cimdUnreachable: true as const } : {}),
      }
    : null;
  return (
    <Form
      target={{
        def,
        item,
        mode,
        account: params.account === "1",
        personal: !!initialAgentIds || params.personal === "1",
        initialAgentIds,
        packagePath: initialAgentIds ? params.packagePath : undefined,
        mcpUrl: initialAgentIds && !def ? params.mcpUrl : undefined,
      }}
      needs={needs}
      problem={params.problem ?? null}
      opened={params.advanced === "1"}
      catalog={catalog.data?.connectors ?? []}
    />
  );
}

/** How the form signs in: the service's page, a key, or the workspace's own OAuth app. */
type Way = "auto" | "key" | "own";

function Form({
  target,
  needs: given,
  problem,
  opened,
  catalog,
}: {
  target: ConnectTarget;
  needs: NeedsKey | null;
  problem: string | null;
  /** Opened for its advanced settings ("Configurações avançadas" on the service's page). */
  opened: boolean;
  catalog: ConnectorDef[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const c = useColors();
  const orgId = useOrgId();
  const actions = useConnectActions();
  const { def, item, mode, initialAgentIds } = target;
  const { scheme } = useTheme();
  const directory = useDirectory();
  const admin = can(org, "manage_connectors");
  const members = useMembers(orgId).data?.length ?? 0;
  // For whom: only who may add the team's chooses, and only a new connection (an account keeps its owner).
  const forWhom = !initialAgentIds && !mode && admin && members > 1 && personalAllowed(def?.id ?? item?.def?.id);
  const [mine, setMine] = useState(Boolean(target.personal) || !admin);
  const own = connectsAsOwn({ ...target, personal: mine }, admin);
  const byAddress = connectsByAddress(target);
  const composio = connectsViaComposio(target);
  // GitHub where this server has the agentes.chat app: the app (the team's) or an account's sign-in.
  const githubApp = useGitHubApp(orgId, def?.id === "github");
  const appOffered =
    def?.id === "github" && !composio && !mode && !target.account && !own && githubApp.data?.installable === true;
  const [how, setHow] = useState<"app" | "account">("app");
  const viaApp = appOffered && how === "app";
  // An account of a server by address: its own address, whatever the catalog says.
  const fixed = item?.server?.serverUrl ?? target.mcpUrl ?? null;
  const [address, setAddress] = useState("");
  // A one-click server that also runs at an address of one's own (a self-hosted copy): typed under advanced settings.
  const ownAddressOffered = fixed === null && def?.kind === "remote_mcp" && def.address !== undefined && !composio;
  const ownAddress = ownAddressOffered ? address.trim() : "";
  const ownUrl = ownAddress && def ? ownServerUrl(def.serverUrl, ownAddress) : null;
  const serverUrl = fixed ?? ownUrl ?? def?.serverUrl ?? "";
  // The connection keeps the one-click server it is, so its tools are classed as that server's there too.
  const preset = ownUrl ? def?.id : item?.server?.preset;
  const listed =
    fixed === null ? def : (catalog.find((d) => d.kind === "remote_mcp" && sameServer(d.serverUrl, fixed)) ?? null);
  const name = def ? connectorName(t, def) : item ? itemName(t, item) : (serverUrl.split("/")[2] ?? serverUrl);
  const [needs, setNeeds] = useState(given);
  const signsIn = byAddress || (def !== null && connectHow(def) !== "key");
  // Nothing connects it here: only the line saying why shows, with no field and no button.
  const unreachable = signInUnreachable(needs, listed);
  const canKey = !unreachable && !composio && (listed === null || listed.auth.includes("api_key") || needs !== null);
  // The workspace's own OAuth app, for a server that lets in only apps it approved: who manages connectors sets it.
  const ownOffered = !unreachable && admin && byAddress && !composio;
  const ways: Way[] = [
    ...(signsIn && !needs ? (["auto"] as const) : []),
    ...(canKey ? (["key"] as const) : []),
    ...(ownOffered ? (["own"] as const) : []),
  ];
  // The service's page unless a key is what it takes: no page here, an account that signed in with one, or a server
  // that answered it needs one (refused for want of approval, an admin's own app).
  const [way, setWay] = useState<Way>(() =>
    needs?.reason === "not_approved" && ownOffered
      ? "own"
      : (needs || (mode && item?.withKey) || !signsIn) && canKey
        ? "key"
        : "auto",
  );
  // Reconectar: the headers the account has, by name. They stay unless new ones are typed or "Remover" drops them.
  const savedHeaders = (mode === "reconnect" && item?.server?.headerNames) || [];
  const canHeaders = byAddress && !composio && (listed === null || savedHeaders.length > 0);
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(savedHeaders.length > 0 ? [] : [BLANK_HEADER]);
  const [dropSaved, setDropSaved] = useState(false);
  const [headersOpen, setHeadersOpen] = useState(savedHeaders.length > 0 || problem !== null);
  const [refused, setRefused] = useState<HeaderRefused | null>(null);
  // The saved headers couldn't be read: kept until the screen closes, so nothing brings "they stay" back.
  const [unreadable, setUnreadable] = useState<HeaderRefused | null>(null);
  const headers = canHeaders ? headersToSend(headerRows, dropSaved) : undefined;
  const sendsHeaders = canHeaders && (headers ? headers.length > 0 : savedHeaders.length > 0);
  // What is assumed, under "Configurações avançadas": for whom, how to sign in, the request headers.
  const hasAdvanced = !viaApp && (forWhom || ways.length > 1 || canHeaders || ownAddressOffered);
  const [advanced, setAdvanced] = useState(opened || problem !== null);
  const wayInAdvanced = hasAdvanced && advanced && ways.length > 1;
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(problem);
  // A Telegram bot connects with the token @BotFather gives, a Clarity project with its Data Export token: not an API
  // key, and each says where to get its own.
  const ownToken = def?.id === "telegram" || def?.id === "clarity" ? def.id : null;
  // A git host (GitLab, Bitbucket, a git server) connects with an access token, and may run at its own address.
  const gitHost = def?.id === "gitlab" || def?.id === "bitbucket" || def?.id === "git" ? def.id : null;
  const keyGuide = keyGuideOf(def?.kind === "remote_mcp" ? def.id : null);
  // A git host's address goes with its key; a one-click server's own address is its `serverUrl`.
  const gitAddress = def?.kind === "catalog" ? def.address : undefined;
  const typedAddress = gitAddress ? address.trim() : "";
  const keyPage = keyPageOf(def?.id, typedAddress);
  const keyLabel = ownToken
    ? t(`connectFlow.${ownToken}.token`)
    : gitHost
      ? t("connectFlow.git.token")
      : t("mobile.connectors.keyLabel", { name });
  const keyHelp = ownToken
    ? t(`connectFlow.${ownToken}.steps`)
    : gitHost
      ? t(`connectFlow.git.tokenHelp.${gitHost}`)
      : null;
  const connectionId = mode === "reconnect" && item?.custom ? item.id : undefined;
  const label = def ? def.label : item?.label;
  // What it is asked for, said under the title: the server's answer, or X's consent.
  const lead = needs
    ? needs.reason === "not_approved"
      ? needsKeyText(t, needs, name, sendsHeaders, way === "own")
      : t(sendsHeaders ? "connectFlow.headers.refused" : "connectorUse.asksKey", { host: name })
    : def?.id === "x"
      ? t("connectFlow.x.consent")
      : undefined;
  const title =
    mode === "reconnect"
      ? t("connectFlow.reconnectTitle", { name })
      : mode === "add"
        ? t("connectorUse.addAccountOf", { name })
        : name;

  const oops = (text: string) => {
    errorHaptic();
    setError(text);
  };
  /** Where a connect landed: a new sign-in that came back as another connection takes its screen's place. */
  let moved = false;
  const landing = {
    item,
    fromPackage: !!initialAgentIds,
    packagePath: target.packagePath,
    onMoved: (id: string) => {
      moved = true;
      router.dismissTo(connectorsHref(`/${encodeURIComponent(id)}`) as never);
    },
  };
  const ended = (end: ConnectEnd) => {
    if (end.kind === "done") {
      if (!moved) goBack();
      return;
    }
    if (end.kind === "closed") return;
    if (end.kind === "needsKey") {
      setNeeds(end.needs);
      if (signInUnreachable(end.needs, listed)) return setWay("auto");
      // Refused for want of approval, an admin's own app is the way in; anyone else gets the key.
      setWay(end.needs.reason === "not_approved" && ownOffered ? "own" : "key");
      // "Check their values": the headers it sent are in sight.
      if (sendsHeaders) {
        setAdvanced(true);
        setHeadersOpen(true);
      }
      return;
    }
    const refusal = headerRefused(headerRows, headers, end.error);
    if (!refusal) return oops(end.text);
    errorHaptic();
    setAdvanced(true);
    setHeadersOpen(true);
    // Its words stand where the saved names were said to stay. Nothing is removed for the person: connecting again
    // is refused again until they type the headers or choose Remover.
    if (savedHeadersUnreadable(end.error) && savedHeaders.length > 0) setUnreadable(refusal);
    else setRefused(refusal);
  };
  /** The service's page, or a server's: its headers go with it, the key is never asked here. */
  const signIn = async () => {
    setError(null);
    setRefused(null);
    if (viaApp) return ended(await actions.installApp());
    if (ownAddress && !ownUrl) return oops(t("connectors.serverUrlInvalid"));
    if (byAddress) {
      return ended(
        await actions.byAddress(
          { serverUrl, name, label, connectionId, headers, own, initialAgentIds, preset },
          landing,
        ),
      );
    }
    if (def) ended(await actions.signIn(def, own, landing));
  };
  const submitKey = async () => {
    // Headers alone connect, and an account's saved ones are removed with no key: with none typed there is none to
    // check or to send.
    if (canHeaders && connectsWithoutKey(headers, savedHeaders) && key.trim() === "") return signIn();
    setError(null);
    setRefused(null);
    if (ownAddress && !ownUrl) return oops(t("connectors.serverUrlInvalid"));
    if (gitAddress && (typedAddress ? !isGitHostAddress(typedAddress) : gitAddress === "required")) {
      return oops(t("connectFlow.git.addressInvalid"));
    }
    if (key.trim().length < 8) return oops(t("mobile.connectors.keyShort"));
    if (byAddress) {
      return ended(
        await actions.byAddress(
          { serverUrl, name, label, apiKey: key.trim(), connectionId, headers, own, initialAgentIds, preset },
          landing,
        ),
      );
    }
    if (!def) return;
    ended(
      await actions.signInWithKey(
        { def, apiKey: key.trim(), serverUrl: typedAddress, own, again: mode === "reconnect" },
        landing,
      ),
    );
  };
  const busy = actions.busy;
  const field = [fieldText("callout"), styles.input, { color: c.ink }];
  // The one-click server whose vendor's steps we know (Meta Ads, where this server has no Meta app of its own).
  const guide = listed?.id === "meta-ads" ? t("connectFlow.ownClient.guide.metaAds") : null;
  // The chosen way's fields: under "Como entrar" while the advanced settings show, else in sight on their own.
  const wayFields = viaApp ? null : way === "key" ? (
    <>
      {keyGuide ? <KeyGuide id={keyGuide} name={label ?? name} /> : null}
      <GroupedHeader>{keyLabel}</GroupedHeader>
      <GroupedList>
        {def?.address && gitHost ? (
          <GroupedField
            label={t("connectFlow.git.address")}
            hint={{
              name: t("common.about", { label: t("connectFlow.git.address") }),
              text: t(`connectFlow.git.addressHelp.${gitHost === "git" ? "git" : "gitlab"}`),
            }}
          >
            <TextInput
              value={address}
              onChangeText={setAddress}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={def.address === "optional" ? "https://gitlab.com" : "https://"}
              placeholderTextColor={c.faint}
              accessibilityLabel={t("connectFlow.git.address")}
              style={field}
              {...NEXT_FIELD}
            />
          </GroupedField>
        ) : null}
        <KeyField value={key} onChange={setKey} label={keyLabel} onSubmit={() => void submitKey()} />
      </GroupedList>
      {keyPage ? (
        <View style={styles.guide}>
          <Button
            variant="text"
            size="card"
            label={t("secret.items.help", { host: siteHost(keyPage) })}
            onPress={() => void WebBrowser.openBrowserAsync(keyPage)}
          />
        </View>
      ) : null}
      {keyHelp ? <GroupedFooter>{keyHelp}</GroupedFooter> : null}
    </>
  ) : way === "own" ? (
    <View style={styles.block}>
      <OwnClient serverUrl={serverUrl} guide={guide} busy={busy} onSaved={() => void signIn()} />
    </View>
  ) : null;

  const mark = def ?? MCP_ICON;
  const guidance =
    !initialAgentIds || lead || way !== "auto"
      ? null
      : !def
        ? t("connectorUse.byAddress.text")
        : composio
          ? composioConnectText(t, def)
          : t("connectFlow.oauthHelp", { name: connectorBrand(def) });
  return (
    <SettingsPage
      title={initialAgentIds ? t("agentPackage.apps") : title}
      {...(lead ? { subtitle: lead } : {})}
      locked={busy}
      {...((way === "own" && !viaApp) || unreachable
        ? {}
        : {
            bottom: (
              <Button
                variant="primary"
                wide
                label={viaApp ? t("githubApp.install") : t("mobile.connectors.connect")}
                loading={busy}
                // Off until a key is typed, as the vault's Connect is.
                disabled={way === "key" && !viaApp && !key.trim()}
                onPress={() => void (way === "key" && !viaApp ? submitKey() : signIn())}
              />
            ),
          })}
    >
      {initialAgentIds ? (
        <View style={styles.access}>
          <View style={[styles.cover, { backgroundColor: c.raised }]}>
            <View style={styles.pattern}>
              <BrandArt
                look={brandLook(mark.iconUrl, mark.brandColor)}
                template="pattern"
                surface={c.raised}
                dark={scheme === "dark"}
                words="down"
              />
            </View>
            <View style={styles.mark}>
              <ConnectorIcon def={mark} label={name} size={72} />
            </View>
            <Text variant="title2" style={styles.center}>
              {t("connectFlow.connectTitle", { name })}
            </Text>
            {!composio && (
              <Text selectable variant="footnote" tone="muted" style={styles.center}>
                {serverUrl}
              </Text>
            )}
            {guidance && <Text style={styles.center}>{guidance}</Text>}
          </View>
          <View style={styles.recipients}>
            <FacePile size={28} ground={c.bg}>
              {initialAgentIds.slice(0, 3).map((id) => (
                <AgentFace key={id} agentId={id} size={28} live={false} />
              ))}
            </FacePile>
            <Text variant="subhead">
              {t("agentPackage.grant", {
                agents: initialAgentIds.map((id) => `@${directory.agentById.get(id)?.handle}`).join(" · "),
              })}
            </Text>
          </View>
        </View>
      ) : null}
      {error ? (
        <View style={styles.block}>
          <Problem key={error} text={error} />
        </View>
      ) : null}
      {appOffered ? (
        <>
          <GroupedHeader>{t("connectFlow.github.how")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              label={t("connectFlow.github.app")}
              sub={t("connectFlow.github.appText")}
              subLines={3}
              checked={how === "app"}
              onPress={() => setHow("app")}
            />
            <GroupedRow
              label={t("connectFlow.github.account")}
              sub={t("connectFlow.github.accountText")}
              subLines={3}
              checked={how === "account"}
              onPress={() => setHow("account")}
            />
          </GroupedList>
          {viaApp ? <GroupedFooter>{t("connectFlow.github.appNote")}</GroupedFooter> : null}
        </>
      ) : null}
      {wayInAdvanced ? null : wayFields}
      {hasAdvanced ? (
        <View style={styles.more}>
          <Button
            variant="text"
            size="sm"
            label={advanced ? t("connectorUse.advancedHide") : t("connectorUse.advanced")}
            onPress={() => setAdvanced(!advanced)}
          />
        </View>
      ) : null}
      {hasAdvanced && advanced ? (
        <>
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
          {ways.length > 1 ? (
            <>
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
            </>
          ) : null}
          {ownAddressOffered ? (
            <GroupedList>
              <GroupedField
                label={t("connectFlow.ownAddress.label")}
                hint={{
                  name: t("common.about", { label: t("connectFlow.ownAddress.label") }),
                  text: t("connectFlow.ownAddress.help", { name }),
                }}
              >
                <TextInput
                  value={address}
                  onChangeText={setAddress}
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={def?.serverUrl}
                  placeholderTextColor={c.faint}
                  accessibilityLabel={t("connectFlow.ownAddress.label")}
                  style={field}
                />
              </GroupedField>
            </GroupedList>
          ) : null}
          {wayInAdvanced ? wayFields : null}
          {canHeaders ? (
            <View style={styles.block}>
              <RequestHeaders
                rows={headerRows}
                saved={savedHeaders}
                dropSaved={dropSaved}
                open={headersOpen}
                refused={refused}
                unreadable={unreadable}
                onOpen={setHeadersOpen}
                onChange={(rows, drop) => {
                  setHeaderRows(rows);
                  setDropSaved(drop);
                  setRefused(null);
                }}
              />
            </View>
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  );
}

/** The key's row: the field as a secret, "Colar" beside it while it is empty. */
export function KeyField({
  value,
  onChange,
  label,
  placeholder,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** Under no header of its own: the label inside the empty field (under one, it would say the header again). */
  placeholder?: string;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={styles.keyRow}>
      <TextInput
        value={value}
        onChangeText={onChange}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        textContentType="none"
        {...(placeholder ? { placeholder, placeholderTextColor: c.faint } : {})}
        accessibilityLabel={label}
        returnKeyType="done"
        onSubmitEditing={onSubmit}
        style={[fieldText("callout"), styles.input, { color: c.ink }]}
      />
      {/* A button keeps to its row's top (`alignSelf: flex-start`): its box holds it on the field's middle. */}
      {value ? null : (
        <View>
          <Button
            variant="secondary"
            size="sm"
            label={t("mobile.connectors.paste")}
            onPress={() => void Clipboard.getStringAsync().then((v) => onChange(v.trim()))}
          />
        </View>
      )}
    </View>
  );
}

/** How to make the key at the vendor, step by step, and a button to where the steps start. */
function KeyGuide({ id, name }: { id: KeyGuideId; name: string }) {
  const { t } = useTranslation();
  return (
    <>
      <GroupedHeader>{t("connectFlow.keyGuide.title")}</GroupedHeader>
      <View style={styles.guide}>
        {(["1", "2", "3", "4"] as const).map((n) => (
          <Text key={n} variant="small" tone="muted">
            {`${n}. `}
            <CodeWords text={t(`connectFlow.keyGuide.${id}.${n}`)} />
          </Text>
        ))}
        <Button
          variant="secondary"
          label={t("connectFlow.keyGuide.open", { name })}
          onPress={() => void WebBrowser.openBrowserAsync(KEY_GUIDES[id])}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  access: { gap: 16, paddingTop: 16 },
  cover: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: CARD_PAD,
    paddingVertical: 24,
    borderRadius: 20,
    overflow: "hidden",
  },
  pattern: { position: "absolute", top: 0, left: 0, right: 0, height: 152 },
  mark: { borderRadius: 22, marginBottom: 4, boxShadow: MARK_SHADOW },
  center: { textAlign: "center" },
  recipients: { gap: 8, paddingHorizontal: 4 },
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
  // A row of the list on its own: a grouped row's height and sides (`GROUPED_ROW`), "Colar" at its end.
  keyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
  },
  // What isn't a grouped list (the headers, the own app's fields, what went wrong) keeps the lists' rhythm.
  block: { paddingTop: 16 },
  // Its words where the groups' headers and footers start, 16 in from the cards.
  more: { alignItems: "flex-start", paddingTop: 8, paddingHorizontal: 16 },
  guide: { gap: 8, paddingHorizontal: 16 },
});
