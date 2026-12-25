import {
  ApiError,
  keys,
  useAiAccounts,
  useAnalyticsSwitch,
  useMe,
  useSetShowActivity,
  useSettings,
} from "@agenteschat/client";
import { formatTimeLeft } from "@agenteschat/client/lib/actions";
import {
  authErrorText,
  emailChangeRefusal,
  errorCode,
  errorText,
  REAUTH_SIGN_IN,
} from "@agenteschat/client/lib/errors";
import { CODE_LENGTH, typedCode } from "@agenteschat/client/lib/join-requests";
import { browserTimezone, isTimeZone } from "@agenteschat/client/lib/routines";
import { isEmail } from "@agenteschat/client/lib/text";
import {
  AffixInput,
  Alert,
  Avatar,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Locked,
  PlanMeter,
  ProviderLogo,
  SettingRow,
  SettingRows,
  Switch,
  useNow,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import type { AuthResult } from "@/auth/client";
import { useAuth } from "@/auth/context";
import { ChangeAvatarDialog } from "@/components/AvatarBuilder";
import { OpenOnPhoneDialog } from "@/components/OpenOnPhone";
import { useOrg } from "@/components/org-context";
import { MyFace } from "@/components/ProfilePhoto";
import { SignInMethods } from "@/components/SignInMethods";
import { StartChoice } from "@/components/StartChoice";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useDirectory } from "@/hooks/useDirectory";
import { useSignInAgain } from "@/hooks/useSignInAgain";
import { localePatch, rememberLocale } from "@/i18n";
import { useOpenParam } from "@/lib/open-param";
import { ownPlanLines, planMeterText } from "@/lib/plan-usage";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { LanguageSelect } from "./LanguageSelect";

/**
 * Configurações › Sua conta: your profile in this workspace (its time zone too), your e-mail and language, whether
 * agents' work shows under their replies, where the app opens, whether your browsers send usage data, opening the
 * phone app and a password for an account without one, your plans' limits (ADR 0063 §5), and last, deleting the
 * account. How the app and conversations look is Aparência's (`AppearanceSettings.tsx`, ADR 0159 addendum of 2026-12-13).
 */
export function AccountSection() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const api = useApi();
  const plans = ownPlanLines(t, useAiAccounts(org.id).data, dir.agents, me.user.id);
  const showActivity = useSetShowActivity(org.id);
  // Product analytics, about the person on every device: only where the server sends it.
  const usage = useAnalyticsSwitch();
  const toast = useToast();
  // Looking at your plans: their usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);
  const [profile, setProfile] = useState(false);
  const [phone, setPhone] = useState(false);
  // The e-mail, adding a password and deleting the account: their dialogs are the account button's, kept in the address
  // so a sign-in again comes back to them, as deleting the workspace is (`?delete=1`).
  const [, setAccount] = useOpenParam("account");
  const mine = dir.memberById.get(me.user.id);
  return (
    <>
      <Card aria-label={t("shell.profile")}>
        <SettingRows>
          <SettingRow
            id="account-profile"
            lead={<MyFace className="account-face" />}
            title={me.user.name}
            value={mine?.handle && `@${mine.handle}`}
            onOpen={() => setProfile(true)}
          />
          <SettingRow
            id="account-email"
            title={t("shell.email.label")}
            status={me.user.email}
            onOpen={() => setAccount("email")}
          />
          <SettingRow id="account-language" title={t("shell.language")}>
            <LanguageSelect
              signedIn
              align="end"
              onPick={(choice) =>
                void api.account.updateMe(localePatch(choice)).catch(() => rememberLocale(choice, true))
              }
            />
          </SettingRow>
          <SettingRow
            id="account-activity"
            title={t("settings.account.activity")}
            hint={t("settings.account.activityHelp")}
          >
            <Switch
              checked={org.showActivity === true}
              onCheckedChange={(on) =>
                showActivity.mutate(on, { onError: () => toast.show(t("settings.account.activityFailed")) })
              }
              aria-label={t("settings.account.activity")}
            />
          </SettingRow>
          <SettingRow id="account-start" title={t("home.start.label")}>
            <StartChoice />
          </SettingRow>
          {usage.shown && (
            <SettingRow id="account-usage" title={t("settings.account.usage")} hint={t("settings.account.usageHelp")}>
              <Switch
                checked={usage.on}
                disabled={usage.saving}
                onCheckedChange={usage.set}
                aria-label={t("settings.account.usage")}
              />
            </SettingRow>
          )}
          <SettingRow id="account-phone" title={t("openOnPhone.title")} onOpen={() => setPhone(true)} />
          <SettingRow
            id="account-password"
            title={t(me.user.hasPassword === false ? "shell.addPassword" : "shell.newPassword")}
            onOpen={() => setAccount("password")}
          />
        </SettingRows>
      </Card>
      <SignInMethods />
      {plans.length > 0 && (
        <Card aria-labelledby="account-plans">
          <CardHeader id="account-plans" title={t("settings.account.plans")} />
          <SettingRows>
            {plans.map((p) => (
              <SettingRow
                key={p.key}
                id={`account-plan-${p.key}`}
                lead={<ProviderLogo id={p.logo} size="sm" />}
                title={p.name}
                status={<PlanMeter compact usage={p.usage} text={planMeterText(t, i18n.language)} />}
                onOpen={() =>
                  void navigate({
                    to: "/org/$orgId/settings/$section",
                    params: { orgId: org.id, section: "usage" },
                    search: { tab: "accounts" },
                  })
                }
              />
            ))}
          </SettingRows>
        </Card>
      )}
      <Card aria-label={t("deleteAccount.menu")} className="settings-danger">
        <SettingRows>
          <SettingRow
            id="account-delete"
            title={t("deleteAccount.menu")}
            status={t("deleteAccount.card.text")}
            onOpen={() => setAccount("delete")}
          />
        </SettingRows>
      </Card>
      <ProfileDialog open={profile} onClose={() => setProfile(false)} />
      <OpenOnPhoneDialog
        open={phone}
        onClose={() => setPhone(false)}
        onAddPassword={() => {
          setPhone(false);
          setAccount("password");
        }}
      />
    </>
  );
}

class AuthRefused extends Error {
  constructor(readonly result: Extract<AuthResult, { ok: false }>) {
    super(result.code);
  }
}

/**
 * "E-mail": the same account under a new address (ADR 0088 §2, addendum 2026-11-13). The new address, then the code
 * emailed to the current one, or for someone who can't open that inbox a sign-in again, which comes back here with the
 * address typed (the dialog is kept in the address, `?account=email`). A current address never confirmed gets no code:
 * only the sign-in again. Then a link goes to the new address, which changes once it is opened. An address never
 * confirmed, and any on a server that sends no e-mail, changes at once.
 */
export function EmailDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  // Also on the sign-up's "check your inbox" screen, before any workspace.
  const current = useMe().data?.user.email ?? "";
  const api = useApi();
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  // The code's: where it went, and when another may go.
  const [sent, setSent] = useState<{ email: string; resendAt: number } | null>(null);
  const [done, setDone] = useState<{ status: "sent" | "changed"; email: string } | null>(null);
  const [reauth, setReauth] = useState(false);
  const signInAgain = useSignInAgain(current);
  const codeOut = (email: string, resendIn: number) => setSent({ email, resendAt: Date.now() + resendIn * 1000 });
  const change = useMutation({
    mutationFn: (input: { newEmail: string; code?: string }) => api.account.changeEmail(input),
    meta: { silent: true },
    onSuccess: (r) => {
      if (r.status === "code") {
        codeOut(r.email, r.resendIn);
        setCode("");
        return;
      }
      setDone(r);
      void qc.invalidateQueries({ queryKey: keys.me });
    },
    onError: (e) => {
      // A code went out a moment ago (a reload, another tab): that one is still good.
      const retryIn = e instanceof ApiError && e.code === "reauth.code_wait" ? Number(e.params?.retryIn) : 0;
      if (retryIn > 0) codeOut(sent?.email ?? current, retryIn);
      if (errorCode(e)?.startsWith("reauth.code")) setCode("");
      if (errorCode(e) === REAUTH_SIGN_IN) setReauth(true);
    },
  });
  const { reset } = change;
  useEffect(() => {
    if (!open) return;
    // Back from signing in again: the address typed before it.
    const typed = sessionStore.get(STORAGE_KEYS.emailChangeAsk);
    sessionStore.remove(STORAGE_KEYS.emailChangeAsk);
    setValue(typed ?? "");
    setCode("");
    setSent(null);
    setDone(null);
    setReauth(false);
    reset();
  }, [open, reset]);
  const left = sent ? Math.max(0, sent.resendAt - Date.now()) : 0;
  // A repaint every second while the countdown runs; the time itself is read just above.
  useNow(left > 0 ? 1000 : false);
  const newEmail = value.trim();
  const ready = sent ? code.length === CODE_LENGTH : isEmail(newEmail);
  const refused = emailChangeRefusal(change.error);
  const said = refused && refused !== "wait" ? errorText(t, change.error) : null;
  const addressError = refused === "address" ? said : null;
  // Before a code field shows (the day's codes spent), a code's refusal stands on its own.
  const codeError = refused === "code" && sent && !reauth ? said : null;
  const other = said && !addressError && !codeError ? said : null;
  const signIn = () => {
    sessionStore.set(STORAGE_KEYS.emailChangeAsk, newEmail);
    void signInAgain();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("shell.email.title")}
      closeLabel={t("common.close")}
      size="sm"
    >
      {done ? (
        <>
          <DialogBody>
            <p aria-live="polite">
              {t(done.status === "changed" ? "shell.email.changed" : "shell.email.sent", { email: done.email })}
            </p>
          </DialogBody>
          <DialogFooter>
            <Button variant="primary" onClick={onClose}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </>
      ) : (
        <form
          style={{ display: "contents" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (reauth) signIn();
            else if (ready && !change.isPending) change.mutate(sent ? { newEmail, code } : { newEmail });
          }}
        >
          <Locked when={change.isPending}>
            <DialogBody>
              <Field
                label={t("shell.email.new")}
                id="me-email"
                hint={{ name: t("common.about", { label: t("shell.email.label") }), text: t("shell.email.help") }}
                error={addressError ?? undefined}
              >
                <Input
                  type="email"
                  autoComplete="email"
                  placeholder={current}
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                    // Another address takes its own code.
                    setSent(null);
                    setReauth(false);
                    setCode("");
                    reset();
                  }}
                  autoFocus
                />
              </Field>
              {sent && !reauth && (
                <Field
                  label={t("proof.code")}
                  id="me-email-code"
                  example={t("proof.sent", { email: sent.email })}
                  error={codeError ?? undefined}
                  labelAside={
                    <button
                      type="button"
                      className="ac-link ac-link--muted"
                      disabled={left > 0 || change.isPending}
                      onClick={() => change.mutate({ newEmail })}
                    >
                      {left > 0 ? t("proof.resendIn", { time: formatTimeLeft(left) }) : t("proof.resend")}
                    </button>
                  }
                >
                  <Input
                    className="ac-input--code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(e) => {
                      setCode(typedCode(e.target.value));
                      reset();
                    }}
                    autoFocus
                  />
                </Field>
              )}
              {sent && reauth && (
                <p className="ac-iconline">
                  <Icon name="lock" size={16} />
                  <span>{t("shell.email.signInInstead")}</span>
                </p>
              )}
              {sent && (
                <p className="small">
                  <button
                    type="button"
                    className="ac-link ac-link--muted"
                    onClick={() => {
                      // Another way to prove it: what the code was refused for no longer applies.
                      setReauth((r) => !r);
                      reset();
                    }}
                  >
                    {t(reauth ? "shell.email.useCode" : "shell.email.cantOpen")}
                  </button>
                </p>
              )}
              {other && <Alert>{other}</Alert>}
            </DialogBody>
          </Locked>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            {reauth ? (
              <Button type="submit" variant="primary">
                {t("proof.signInButton")}
              </Button>
            ) : (
              <Button type="submit" variant="primary" disabled={!ready || change.isPending} loading={change.isPending}>
                {t("shell.email.change")}
              </Button>
            )}
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

/** My name (the account's, the same in every workspace), photo, handle and time zone here. */
export function ProfileDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const auth = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const mine = dir.memberById.get(me.user.id);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [zone, setZone] = useState("");
  const [useOrgZone, setUseOrgZone] = useState(false);
  const orgZone = useSettings(org.id).data?.timezone;
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(me.user.name);
    setHandle(mine?.handle ?? "");
    setZone(mine?.timezone || browserTimezone() || "UTC");
    setUseOrgZone(false);
    setError(null);
  }, [open, mine, me.user.name]);
  const zoneOk = useOrgZone || isTimeZone(zone.trim());
  const nameOk = name.trim() !== "";
  const save = useMutation({
    mutationFn: async () => {
      if (name.trim() !== me.user.name) {
        const result = await auth.updateName(name.trim());
        if (!result.ok) throw new AuthRefused(result);
      }
      await api.orgs.updateMe(org.id, {
        handle: handle.trim() || undefined,
        timezone: useOrgZone ? null : zone.trim(),
      });
    },
    meta: { silent: true },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.me });
      void qc.invalidateQueries({ queryKey: keys.members(org.id) });
      void qc.invalidateQueries({ queryKey: keys.people(org.id) });
      toast.show(t("shell.profileSaved"));
      onClose();
    },
    onError: (e) => setError(e instanceof AuthRefused ? authErrorText(t, e.result) : errorText(t, e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("shell.profileTitle")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (zoneOk && nameOk && !save.isPending) save.mutate();
        }}
      >
        <Locked when={save.isPending}>
          <DialogBody>
            <div className="row" style={{ gap: 12, alignItems: "center" }}>
              <Avatar name={me.user.name} size="lg" imageUrl={mine?.image ?? me.user.image} />
              <span style={{ fontWeight: 600, flex: 1 }}>{t("photo.label")}</span>
              <Button size="sm" type="button" onClick={() => setAsk(true)}>
                {t("photo.change")}
              </Button>
            </div>
            <Field label={t("auth.yourName")} id="me-name" error={nameOk ? undefined : t("shell.nameEmpty")}>
              <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </Field>
            <Field label={t("shell.handle")} id="me-handle">
              <AffixInput prefix="@" value={handle} onChange={(e) => setHandle(e.target.value)} />
            </Field>
            <Field
              label={t("shell.timezone")}
              id="me-zone"
              hint={{ name: t("common.about", { label: t("shell.timezone") }), text: t("shell.timezoneHelp") }}
              error={!zoneOk ? t("shell.timezoneInvalid") : undefined}
            >
              <ZoneSelect value={(useOrgZone && orgZone) || zone || "UTC"} disabled={useOrgZone} onChange={setZone} />
            </Field>
            <span className="row" style={{ gap: 8, alignItems: "center" }}>
              <Checkbox id="me-zone-org" checked={useOrgZone} onCheckedChange={setUseOrgZone} />
              <label htmlFor="me-zone-org">{t("shell.useOrgZone")}</label>
            </span>
            {error && <Alert>{error}</Alert>}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!zoneOk || !nameOk || save.isPending}
            loading={save.isPending}
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
      <ChangeAvatarDialog open={ask} onClose={() => setAsk(false)} />
    </Dialog>
  );
}
