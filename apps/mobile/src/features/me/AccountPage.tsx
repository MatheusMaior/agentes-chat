import {
  ApiError,
  keys,
  useAnalyticsSwitch,
  useApi,
  useMe,
  useSettings,
  useSignIns,
  useUnlinkSignIn,
} from "@agenteschat/client";
import {
  emailChangeRefusal,
  errorCode,
  errorText,
  knownErrorText,
  REAUTH_SIGN_IN,
} from "@agenteschat/client/lib/errors";
import { CODE_LENGTH, typedCode } from "@agenteschat/client/lib/join-requests";
import { browserTimezone, zoneDisplayName } from "@agenteschat/client/lib/routines";
import { SIGN_IN_NAMES, signInStatus } from "@agenteschat/client/lib/sign-ins";
import { isEmail } from "@agenteschat/client/lib/text";
import { filterZones, type ZoneOption, zoneId, zoneOptions } from "@agenteschat/ui/timezones";
import { type SheetDetent, TrueSheet } from "@lodev09/react-native-true-sheet";
import { useQueryClient } from "@tanstack/react-query";
import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authClient } from "@/lib/auth";
import { serverUrl } from "@/lib/server";
import { useOrg, useOrgMaybe } from "@/providers/org";
import {
  Button,
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  PersonAvatar,
  SearchField,
  SHEET_GAP,
  SHEET_X,
  SheetContent,
  Text,
  useSheetProps,
  useTheme,
  useToast,
} from "@/ui";
import { SocialMark } from "@/ui/auth/SocialMarks";
import { router } from "@/ui/navigation";
import { sheetColors } from "@/ui/palette";
import { SHEET_TOP } from "@/ui/Sheet";
import { ThemeColorsOverride } from "@/ui/theme";
import { openOwnPage } from "../ai/parts";
import { useLinkGitHubHere } from "../connectors/GitHubApp";
import { SheetHeader } from "../new/parts";
import { confirmAction, ResendCode, Uploading, useUnsavedGuard } from "../settings/parts";
import { useColors, useDirectory, useMeId } from "../shared/hooks";
import { goBack, PushedHeader } from "../shared/parts";
import { usePersonPhoto } from "../shared/photo";
import { useLeavePage } from "../shared/SplitPanes";
import { type AccountDraft, accountChanges, accountProblem, handleErrorKey } from "./logic";
import { Page, refreshProfile, setAccountDraft, useAccountDraft, useChangePhoto } from "./parts";

/** The photo on Conta. */
const PHOTO = 92;

/** A zone as the list says it: "Horário de Brasília" (a friendly name) or the city. */
const zoneName = (zone: string, locale: string) =>
  zoneDisplayName(zone, locale) ?? (zone.split("/").pop() ?? zone).replace(/_/g, " ");

/**
 * Conta: the photo and "Alterar foto", Nome (editable), E-mail (read only),
 * then in this workspace your @ and the time zone (Fuso, pushed over it), as the web's Perfil. "OK" in the bar
 * saves and goes back (beside a list on a large screen, ADR 0212: it stays, showing what was saved); "Sign in on a
 * computer" (a code for another computer's sign-in page), then Apagar conta at the end.
 */
export function AccountPage() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const meId = useMeId();
  const org = useOrg();
  const dir = useDirectory();
  const mine = meId ? dir.memberById.get(meId) : undefined;
  const photo = usePersonPhoto(mine?.avatarUrl ?? mine?.image ?? me.data?.user.image);
  // The form starts from the profile when Conta opens (Fuso, over it, changes its zone) and is dropped when it closes.
  // Taken once both the account and this workspace's profile are in, so an @ still loading never reads as empty.
  const loaded = Boolean(me.data && mine);
  const [initial, setInitial] = useState<AccountDraft>(() => ({
    name: me.data?.user.name ?? "",
    handle: mine?.handle ?? "",
    zone: mine?.timezone ?? null,
  }));
  const [seeded, setSeeded] = useState(loaded);
  useEffect(() => {
    if (seeded || !loaded) return;
    setSeeded(true);
    setInitial({ name: me.data?.user.name ?? "", handle: mine?.handle ?? "", zone: mine?.timezone ?? null });
  }, [seeded, loaded, me.data, mine]);
  useEffect(() => {
    setAccountDraft(initial);
    return () => setAccountDraft(null);
  }, [initial]);
  const draft = useAccountDraft() ?? initial;
  const setDraft = setAccountDraft;
  const [saving, setSaving] = useState(false);
  const { changePhoto, uploading } = useChangePhoto();
  const [error, setError] = useState<string | null>(null);
  const handleField = useRef<TextInputInstance | null>(null);

  // A message from the last OK goes away once the form changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared on every edit of the form
  useEffect(() => setError(null), [draft]);

  const problem = accountProblem(draft);
  const changes = accountChanges(initial, draft);
  const changed = Boolean(changes.name || changes.profile);
  // Show what's wrong once the person changed something (not on a fresh, untouched form).
  const shownProblem = changed && problem ? t(`mobile.me.account.${problem}`) : null;
  // Back with a changed name, @ or zone asks first; Fuso and E-mail open over this screen and keep the form.
  const leave = useUnsavedGuard(changed);
  // Back where it was opened from; beside a list on a large screen (ADR 0212) it stays, drawn afresh.
  const leavePage = useLeavePage();

  const save = async () => {
    if (saving) return;
    // Nothing to save (a new photo saves on its own): OK just closes, as it says.
    if (!changed) return leavePage();
    if (problem) return setError(t(`mobile.me.account.${problem}`));
    setSaving(true);
    setError(null);
    try {
      if (changes.name) {
        const res = await authClient().updateUser({ name: changes.name });
        if (res.error) throw new Error(res.error.message ?? "");
      }
      if (changes.profile) await api.orgs.updateMe(org.orgId, changes.profile);
      refreshProfile(qc, org.orgId);
      toast({ title: t("mobile.me.account.saved") });
      leave();
      leavePage();
    } catch (e) {
      const key = e instanceof ApiError ? handleErrorKey(e.code) : null;
      setError(key ? t(`mobile.me.account.${key}`) : t("mobile.app.failed"));
    } finally {
      setSaving(false);
    }
  };

  const input = [fieldText("callout"), styles.input, { color: c.ink }];
  const zoneLabel = draft.zone ? zoneName(draft.zone, i18n.language) : t("mobile.me.account.orgZone");
  return (
    <Page
      title={t("mobile.me.account.title")}
      action={{
        label: t("mobile.me.account.save"),
        disabled: saving,
        onPress: () => void save(),
      }}
      locked={saving}
    >
      <View style={styles.photo}>
        <View>
          <PersonAvatar name={draft.name || "?"} size={PHOTO} photo={photo} />
          {uploading ? <Uploading style={styles.photoBusy} /> : null}
        </View>
        {/* The design system's text button (its press and haptic), centered under the photo by its own box. */}
        <View>
          <Button
            variant="text"
            size="sm"
            label={t("mobile.me.account.changePhoto")}
            disabled={uploading}
            onPress={changePhoto}
          />
        </View>
      </View>
      <GroupedList>
        <GroupedField label={t("mobile.me.account.name")}>
          <TextInput
            value={draft.name}
            onChangeText={(name) => setDraft({ ...draft, name })}
            placeholder={t("mobile.me.account.namePlaceholder")}
            placeholderTextColor={c.faint}
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
            // Return hands the keyboard to the @ below, never closing it.
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => handleField.current?.focus()}
            accessibilityLabel={t("mobile.me.account.name")}
            style={input}
          />
        </GroupedField>
        <GroupedField label={t("mobile.me.account.email")} onPress={() => router.push("/me/email")}>
          <Text variant="callout">{me.data?.user.email ?? ""}</Text>
        </GroupedField>
      </GroupedList>
      <GroupedHeader>{t("mobile.me.account.inWorkspace", { org: org.org?.name ?? "" })}</GroupedHeader>
      <GroupedList>
        <GroupedField label={t("mobile.me.account.handle")}>
          <View style={styles.handle}>
            <Text variant="callout" tone="faint">
              @
            </Text>
            <TextInput
              ref={handleField}
              value={draft.handle}
              onChangeText={(handle) => setDraft({ ...draft, handle })}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              returnKeyType="done"
              accessibilityLabel={t("mobile.me.account.handle")}
              style={input}
            />
          </View>
        </GroupedField>
        <GroupedField
          label={t("mobile.me.account.timezone")}
          hint={{
            name: t("common.about", { label: t("mobile.me.account.timezone") }),
            text: t("mobile.me.account.timezoneHint"),
          }}
          onPress={() => router.push("/me/zone")}
        >
          <Text variant="callout">{zoneLabel}</Text>
        </GroupedField>
      </GroupedList>
      {shownProblem || error ? (
        <Text variant="footnote" tone="danger" style={styles.error} accessibilityLiveRegion="polite">
          {shownProblem ?? error}
        </Text>
      ) : null}
      <SignInRows />
      <UsageRow />
      <View style={styles.gapBig} />
      <GroupedList>
        <GroupedRow
          icon="laptop"
          label={t("mobile.me.computerSignIn.title")}
          chevron
          onPress={() => router.push("/me/computer-sign-in")}
        />
      </GroupedList>
      <View style={styles.gapBig} />
      <GroupedList>
        {/* Plain red words at the page's foot, as every destructive row of the settings; its page says what goes. */}
        <GroupedRow
          label={t("mobile.me.deleteAccount")}
          danger
          centered
          onPress={() => router.push("/account-delete")}
        />
      </GroupedList>
    </Page>
  );
}

/**
 * Ways to sign in, as on the web's Sua conta: each linked provider with Unlink (never the last way in, `sign_in.last`),
 * and GitHub to link through the server's GitHub App (so the person's comments on GitHub wake agents). Linking Google or
 * Apple goes through their own sign-in in a browser session, which the phone doesn't have: on the web.
 */
/**
 * Product analytics, about the person on every device (ADR 0274): a switch, only where the server sends it, as the web's
 * Settings › Account.
 */
function UsageRow() {
  const { t } = useTranslation();
  const usage = useAnalyticsSwitch();
  if (!usage.shown) return null;
  return (
    <>
      <View style={styles.gapBig} />
      <GroupedList>
        <GroupedRow
          icon="chart"
          label={t("settings.account.usage")}
          hint={{
            name: t("common.about", { label: t("settings.account.usage") }),
            text: t("settings.account.usageHelp"),
          }}
          toggle={usage.on}
          disabled={usage.saving}
          onPress={() => usage.set(!usage.on)}
        />
      </GroupedList>
    </>
  );
}

function SignInRows() {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const list = useSignIns();
  const unlink = useUnlinkSignIn();
  const link = useLinkGitHubHere("account");
  const providers = (list.data?.providers ?? []).filter((p) => p.linked || p.link === "app");
  if (providers.length === 0) return null;
  return (
    <>
      <GroupedHeader>{t("signIns.title")}</GroupedHeader>
      <GroupedList>
        {providers.map((p) => {
          const provider = SIGN_IN_NAMES[p.id];
          const drop = () =>
            unlink.mutate(p.id, {
              onSuccess: () => toast({ title: t("signIns.unlinked", { provider }) }),
              onError: (error) => toast({ title: knownErrorText(t, error) ?? t("mobile.app.failed"), icon: "x" }),
            });
          return (
            <GroupedRow
              key={p.id}
              leading={<SocialMark provider={p.id} color={c.ink} />}
              label={provider}
              sub={signInStatus(t, p)}
              value={t(p.linked ? "signIns.unlink" : "signIns.link")}
              disabled={unlink.isPending || link.busy}
              onPress={() =>
                p.linked
                  ? confirmAction({
                      title: t("signIns.unlinkName", { provider }),
                      action: t("signIns.unlink"),
                      cancel: t("common.cancel"),
                      onConfirm: drop,
                    })
                  : link.run()
              }
            />
          );
        })}
      </GroupedList>
    </>
  );
}

/**
 * E-mail, pushed over Conta: the same account under a new address, as on the web (ADR 0088 §2, addendum 2026-11-13). The
 * new address, then the code emailed to the current one, then a link to the new address, which changes it once opened.
 * Someone who can't open that inbox, or whose address was never confirmed (no code goes there), signs in again on the
 * website, where the same dialog opens: the phone has no sign-in while signed in, and signing out here would drop the
 * messages it is still sending. On a server that sends no e-mail it changes at once.
 */
export function EmailPage() {
  const { t } = useTranslation();
  const me = useMe();
  const api = useApi();
  const org = useOrg();
  const qc = useQueryClient();
  const c = useColors();
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  // The code's: where it went, and when another may go.
  const [sent, setSent] = useState<{ email: string; resendAt: number } | null>(null);
  const [done, setDone] = useState<{ status: "sent" | "changed"; email: string } | null>(null);
  const [cantOpen, setCantOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = me.data?.user.email ?? "";
  const newEmail = value.trim();
  const ready = sent ? code.length === CODE_LENGTH : isEmail(newEmail);
  const codeOut = (email: string, resendIn: number) => setSent({ email, resendAt: Date.now() + resendIn * 1000 });
  const ask = async (withCode: boolean) => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await api.account.changeEmail(withCode ? { newEmail, code } : { newEmail });
      if (r.status === "code") {
        codeOut(r.email, r.resendIn);
        setCode("");
        return;
      }
      setDone(r);
      await qc.invalidateQueries({ queryKey: keys.me });
    } catch (e) {
      const refused = emailChangeRefusal(e);
      // A code went out a moment ago (another try, another device): that one is still good.
      if (refused === "wait") codeOut(sent?.email ?? current, e instanceof ApiError ? Number(e.params?.retryIn) : 60);
      else {
        if (refused === "code") setCode("");
        if (errorCode(e) === REAUTH_SIGN_IN) setCantOpen(true);
        setError(errorText(t, e));
      }
    } finally {
      setSending(false);
    }
  };
  const input = [fieldText("callout"), styles.input, { color: c.ink }];
  return (
    <Page
      title={t("shell.email.title")}
      {...(done
        ? {}
        : {
            // The title says what the page changes: its word moves the change on (a code first, then the change).
            action: {
              label: t("common.continue"),
              disabled: sending || !ready,
              onPress: () => void ask(sent !== null),
            },
          })}
      locked={sending}
    >
      {done ? (
        <Text variant="callout" style={styles.error} accessibilityLiveRegion="polite">
          {t(done.status === "changed" ? "shell.email.changed" : "shell.email.sent", { email: done.email })}
        </Text>
      ) : (
        <>
          <GroupedList>
            <GroupedField label={t("shell.email.new")}>
              <TextInput
                value={value}
                onChangeText={(v) => {
                  setValue(v);
                  // Another address takes its own code.
                  setSent(null);
                  setCode("");
                  setCantOpen(false);
                  setError(null);
                }}
                placeholder={current}
                placeholderTextColor={c.faint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                textContentType="emailAddress"
                returnKeyType="done"
                onSubmitEditing={() => {
                  if (isEmail(newEmail)) void ask(false);
                }}
                accessibilityLabel={t("shell.email.new")}
                style={input}
              />
            </GroupedField>
            {sent ? (
              <GroupedField label={t("proof.code")}>
                <TextInput
                  value={code}
                  onChangeText={(v) => {
                    setCode(typedCode(v));
                    setError(null);
                  }}
                  autoFocus
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    if (code.length === CODE_LENGTH) void ask(true);
                  }}
                  accessibilityLabel={t("proof.code")}
                  style={input}
                />
              </GroupedField>
            ) : null}
          </GroupedList>
          <GroupedFooter>{sent ? t("proof.sent", { email: sent.email }) : t("shell.email.help")}</GroupedFooter>
          {error ? (
            <Text variant="footnote" tone="danger" style={styles.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          {sent ? (
            <View style={styles.acts}>
              <ResendCode resendAt={sent.resendAt} disabled={sending} onPress={() => void ask(false)} />
              <Button
                variant="ghost"
                size="sm"
                label={t("shell.email.cantOpen")}
                onPress={() => {
                  setCantOpen((open) => !open);
                  setError(null);
                }}
              />
            </View>
          ) : null}
          {cantOpen ? (
            <View style={styles.web}>
              {sent ? (
                <Text variant="footnote" tone="muted">
                  {t("mobile.me.account.emailWebLead")}
                </Text>
              ) : null}
              <Button
                variant="secondary"
                label={t("mobile.me.account.emailWeb")}
                onPress={() => openOwnPage(`${serverUrl()}/org/${org.orgId}/settings/account?account=email`)}
              />
            </View>
          ) : null}
        </>
      )}
    </Page>
  );
}

/** Fuso, pushed over Conta: a pick goes into Conta's form and back to it ("Usar o fuso do workspace" is null). */
export function ZonePage() {
  const { t } = useTranslation();
  const draft = useAccountDraft();
  return (
    <ZoneList
      title={t("mobile.me.zone.title")}
      value={draft?.zone ?? null}
      withWorkspace
      onPick={(zone) => {
        if (draft) setAccountDraft({ ...draft, zone });
        goBack();
      }}
    />
  );
}

interface ZoneListProps {
  title: string;
  value: string | null;
  withWorkspace?: boolean;
  onPick: (zone: string | null) => void;
}

/**
 * A time zone chosen on a screen of its own (Conta's Fuso, a routine's "Fuso horário"): the search, "Usar o fuso do
 * workspace" (`withWorkspace`: a pick of null), then the suggested zones and every other. Inside a workspace its zone
 * and its people's are suggested too; before there is one, the phone's. The first run picks it in `ZoneSheet`.
 */
export function ZoneList(props: ZoneListProps) {
  const org = useOrgMaybe();
  return org ? <WorkspaceZoneList {...props} orgId={org.orgId} /> : <ZonePicker {...props} orgZone={null} people="" />;
}

/** In a workspace: its own zone and its people's suggested first. */
function WorkspaceZoneList({ orgId, ...props }: ZoneListProps & { orgId: string }) {
  const settings = useSettings(orgId);
  const dir = useDirectory();
  const people = [...dir.memberById.values()].map((m) => m.timezone).join(",");
  return <ZonePicker {...props} orgZone={settings.data?.timezone ?? null} people={people} />;
}

/** The zones to offer: the suggested ones first (the one in use, the phone's, the workspace's, its people's), then all. */
function useZoneOptions(value: string | null, orgZone: string | null, people: string) {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const suggested = [value ?? "", browserTimezone() ?? "", orgZone ?? "", ...people.split(","), "UTC"].filter(
      Boolean,
    );
    return zoneOptions(suggested, (z) => zoneDisplayName(z, i18n.language));
  }, [value, orgZone, people, i18n.language]);
}

/** A zone of the list, or the header of its group ("Sugeridos", "Todos"). */
type ZoneItem = ZoneOption | { header: string };

/**
 * The zones sheet's height: the whole screen however many zones the search leaves, so it never jumps at a keystroke or
 * collapses when nothing matches (its list is virtual: it has no height of its own to take).
 */
const ZONE_DETENTS: SheetDetent[] = [1];

/**
 * The first run's time zone, in a sheet over it (the first run sits outside the navigator, so no screen is pushed):
 * the sheet's bar with × and the search stay on top while the zones scroll under them, the phone's own suggested
 * first. The zones are a virtualized list, as on the pushed screen (`ZonePicker`): every zone mounted at once (several
 * hundred rows) held the sheet up as it opened. They are made only while the sheet is up.
 */
export function ZoneSheet({
  open,
  onClose,
  title,
  value,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  value: string | null;
  onPick: (zone: string) => void;
}) {
  const { t } = useTranslation();
  const { colors, scheme } = useTheme();
  const ref = useRef<TrueSheet>(null);
  const list = useRef<FlatList<ZoneItem>>(null);
  const [query, setQuery] = useState("");
  // From the moment it opens until it is off the screen, so the list never empties while the sheet slides away.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const props = useSheetProps({
    open,
    onClose,
    onGone: () => {
      setShown(false);
      setQuery("");
    },
    ref,
    detents: ZONE_DETENTS,
  });
  // The bar over the list reads the sheet's colors, as every sheet's pinned header does.
  const inside = useMemo(() => sheetColors(colors, scheme), [colors, scheme]);
  return (
    <TrueSheet
      ref={ref}
      {...props}
      scrollableRef={list}
      style={styles.fill}
      header={
        <View>
          <ThemeColorsOverride colors={inside}>
            <View style={styles.sheetHead}>
              <SheetHeader title={title} onPress={onClose} />
              <SearchField value={query} onChangeText={setQuery} placeholder={t("mobile.me.zone.search")} />
            </View>
          </ThemeColorsOverride>
        </View>
      }
    >
      <SheetContent fill>
        {shown ? <ZoneSheetRows listRef={list} value={value} query={query} onPick={onPick} /> : null}
      </SheetContent>
    </TrueSheet>
  );
}

/** The sheet's zones: the suggested group, then every other (or what the search finds), drawn as the list scrolls. */
function ZoneSheetRows({
  listRef,
  value,
  query,
  onPick,
}: {
  listRef: RefObject<FlatList<ZoneItem> | null>;
  value: string | null;
  query: string;
  onPick: (zone: string) => void;
}) {
  const { t } = useTranslation();
  const options = useZoneOptions(value, null, "");
  const q = query.trim();
  const rows = useMemo<ZoneItem[]>(
    () =>
      q
        ? filterZones([...options.suggested, ...options.rest], q)
        : [
            { header: t("mobile.me.zone.suggested") },
            ...options.suggested,
            { header: t("mobile.me.zone.all") },
            ...options.rest,
          ],
    [q, options, t],
  );
  // One pick for every row, whatever the owner hands down on each render: the rows stay as they were drawn.
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const pick = useCallback((zone: string) => pickRef.current(zone), []);
  // A group starts after a header (or the top) and ends before the next one (or the end).
  const edge = (i: number) => {
    const row = rows[i];
    return row === undefined || "header" in row;
  };
  return (
    <FlatList
      ref={listRef}
      data={rows}
      keyExtractor={(r) => ("header" in r ? `h:${r.header}` : r.zone)}
      style={styles.fill}
      keyboardShouldPersistTaps="handled"
      // A drag down the zones puts the keyboard away, as on every sheet with a field.
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
      initialNumToRender={20}
      contentContainerStyle={styles.zoneSheetList}
      ListEmptyComponent={<GroupedFooter>{t("common.noMatch", { q: q })}</GroupedFooter>}
      renderItem={({ item, index }) =>
        "header" in item ? (
          // The sheet's rhythm between a header and its group, and before the next header.
          <View style={index === 0 ? styles.zoneHeadFirst : styles.zoneHead}>
            <GroupedHeader>{item.header}</GroupedHeader>
          </View>
        ) : (
          <ZoneRow
            option={item}
            checked={item.zone === zoneId(value ?? "")}
            first={edge(index - 1)}
            last={edge(index + 1)}
            onPick={pick}
          />
        )
      }
    />
  );
}

function ZonePicker({
  title,
  value,
  withWorkspace = false,
  onPick,
  orgZone,
  people,
}: ZoneListProps & {
  orgZone: string | null;
  /** The people's zones, comma-separated (a stable dependency). */
  people: string;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const options = useZoneOptions(value, orgZone, people);
  const q = query.trim();
  const rows: (ZoneOption | { header: string })[] = q
    ? filterZones([...options.suggested, ...options.rest], q)
    : [
        { header: t("mobile.me.zone.suggested") },
        ...options.suggested,
        { header: t("mobile.me.zone.all") },
        ...options.rest,
      ];
  // A group starts after a header (or the top) and ends before the next one (or the end).
  const edge = (i: number) => {
    const row = rows[i];
    return row === undefined || "header" in row;
  };

  return (
    <View style={[styles.fill, { backgroundColor: c.grouped }]}>
      <PushedHeader title={title} solid={false} grouped />
      <FlatList
        data={rows}
        keyExtractor={(r) => ("header" in r ? `h:${r.header}` : r.zone)}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        initialNumToRender={20}
        contentContainerStyle={[styles.zoneList, { paddingBottom: 24 + insets.bottom }]}
        ListHeaderComponent={
          <>
            <View style={styles.search}>
              <SearchField value={query} onChangeText={setQuery} placeholder={t("mobile.me.zone.search")} />
            </View>
            {q || !withWorkspace ? null : (
              <GroupedList>
                <GroupedRow
                  label={t("mobile.me.zone.useOrg")}
                  {...(orgZone ? { sub: zoneName(orgZone, i18n.language) } : {})}
                  checked={value === null}
                  onPress={() => onPick(null)}
                />
              </GroupedList>
            )}
          </>
        }
        ListEmptyComponent={<GroupedFooter>{t("common.noMatch", { q: q })}</GroupedFooter>}
        renderItem={({ item, index }) =>
          "header" in item ? (
            <GroupedHeader>{item.header}</GroupedHeader>
          ) : (
            <ZoneRow
              option={item}
              checked={item.zone === zoneId(value ?? "")}
              first={edge(index - 1)}
              last={edge(index + 1)}
              onPick={onPick}
            />
          )
        }
      />
    </View>
  );
}

/**
 * One zone, a row of a GroupedList drawn piece by piece so the long list stays virtualized: the group's corners on its
 * first and last row, the hairline from the text on, and the group's shadow kept to its sides where two rows meet.
 * Memoized: a row redraws only when its own zone, check or place in the group changes.
 */
const ZoneRow = memo(function ZoneRow({
  option,
  checked,
  first,
  last,
  onPick,
}: {
  option: ZoneOption;
  checked: boolean;
  first: boolean;
  last: boolean;
  onPick: (zone: string) => void;
}) {
  const { colors: c, shadows } = useTheme();
  return (
    <View style={[styles.zoneClip, first && styles.zoneClipFirst, last && styles.zoneClipLast]}>
      <View
        style={[
          styles.zoneRow,
          first && styles.zoneFirst,
          last && styles.zoneLast,
          { backgroundColor: c.raised, boxShadow: first ? `${shadows.e1}, ${shadows.top}` : shadows.e1 },
        ]}
      >
        {first ? null : <View style={[styles.zoneDivider, { backgroundColor: c.line2 }]} />}
        <GroupedRow
          label={option.name}
          // UTC's offset is its name: said once.
          {...(option.offsetLabel === option.name ? {} : { value: option.offsetLabel })}
          checked={checked}
          onPress={() => onPick(option.zone)}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  // The zones sheet's bar and search, on every sheet's side margin, over the list: a sheet's padded body, its room
  // under the grabber (Android: the handle's band) its own, so the bar draws only its row here and its close stands
  // where every sheet's does.
  sheetHead: {
    paddingHorizontal: SHEET_X,
    paddingTop: SHEET_TOP,
    paddingBottom: 8,
    gap: 4,
  },
  // A sheet's body under a pinned header (`useSheetBody(8)`); its gap between blocks is the headers' own room here.
  zoneSheetList: { paddingHorizontal: SHEET_X, paddingTop: 8, paddingBottom: 24 },
  zoneHeadFirst: { paddingBottom: SHEET_GAP },
  zoneHead: { paddingTop: SHEET_GAP, paddingBottom: SHEET_GAP },
  fill: { flex: 1 },
  photo: { alignItems: "center", gap: 8, paddingTop: 6, paddingBottom: 14 },
  photoBusy: { width: PHOTO, height: PHOTO, borderRadius: PHOTO / 2 },
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
  handle: { flexDirection: "row", alignItems: "center", gap: 1 },
  error: { paddingTop: 8, paddingHorizontal: 16 },
  // Under the code's footer: its two quiet actions, their words on the footer's 16 (a small button pads 12), then the
  // way to the website when asked for.
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 4, paddingTop: 4 },
  web: { gap: 10, paddingHorizontal: 16, paddingTop: 8 },
  gapBig: { height: 24 },
  search: { paddingTop: 4, paddingBottom: 8 },
  zoneList: { paddingHorizontal: 16 },
  // Room for the shadow beside the rows (and above and below the group), cut where two rows meet: no line across.
  zoneClip: { overflow: "hidden", marginHorizontal: -6, paddingHorizontal: 6 },
  zoneClipFirst: { marginTop: -6, paddingTop: 6 },
  zoneClipLast: { marginBottom: -6, paddingBottom: 6 },
  // GroupedList's numbers: radius 14, the hairline from the row's text on.
  zoneRow: { overflow: "hidden" },
  zoneFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  zoneLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },
  zoneDivider: { height: StyleSheet.hairlineWidth, marginLeft: GROUPED_ROW.padX },
});
