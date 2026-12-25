import { ApiError, keys, type Me, type PhoneSignIn } from "@agenteschat/client";
import { formatTimeLeft } from "@agenteschat/client/lib/actions";
import { deviceSignInLimitText } from "@agenteschat/client/lib/errors";
import { connectLink, isLoopback, isTailnet, serverHost, signInLink } from "@agenteschat/client/lib/server";
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  PixelSpinner,
  ProviderLogo,
  QrCode,
  SwapLabel,
  TabPanel,
  Tabs,
} from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useCopied } from "@/components/invite/copied";
import { useNow } from "@/components/missions/MissionBits";
import { LocalOnlyNote } from "@/components/ThisMac";
import { Trans } from "@/i18n/Trans";
import { usePhoneStores } from "@/lib/phone-apps";

/** A new code this long before the one on screen expires, so a scan never meets an expired one. */
const RENEW_BEFORE_MS = 20_000;

/** Tailscale's app in each phone store. */
const TAILSCALE_STORES = {
  appStore: "https://apps.apple.com/app/tailscale/id1470499037",
  googlePlay: "https://play.google.com/store/apps/details?id=com.tailscale.ipn",
} as const;

type DeviceTab = "phone" | "computer";

/**
 * "Open on another device" (Settings › Your account): a one-time sign-in as this person for their phone (a QR code
 * that opens the phone app on this server) or another computer (a code to type on its sign-in page, or a link to
 * open there). Each works once for a few minutes, and a new one takes its place while the dialog is open.
 * `onAddPassword`: an account with no password is offered one on the Computer tab, for signing in there later.
 */
export function OpenOnPhoneDialog({
  open,
  onClose,
  tab = "phone",
  onAddPassword,
}: {
  open: boolean;
  onClose: () => void;
  tab?: DeviceTab;
  onAddPassword?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [view, setView] = useState<DeviceTab>(tab);
  useEffect(() => {
    if (open) setView(tab);
  }, [open, tab]);
  // Each tab keeps its sign-in while the dialog is open (a switch back mints none, which the hourly cap counts);
  // closing drops both, so the next opening never shows one already traded.
  useEffect(() => {
    if (open) return () => queryClient.removeQueries({ queryKey: keys.phoneSignIn });
  }, [open, queryClient]);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("openOnPhone.title")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        {open && (
          <Tabs
            value={view}
            onValueChange={setView}
            label={t("openOnPhone.title")}
            variant="segmented"
            items={[
              { value: "phone", label: t("openOnPhone.tabPhone") },
              { value: "computer", label: t("openOnPhone.tabComputer") },
            ]}
          >
            <TabPanel value="phone">{view === "phone" && <DeviceCode view="phone" />}</TabPanel>
            <TabPanel value="computer">
              {view === "computer" && <DeviceCode view="computer" onAddPassword={onAddPassword} />}
            </TabPanel>
          </Tabs>
        )}
      </DialogBody>
    </Dialog>
  );
}

/** A shown sign-in within `RENEW_BEFORE_MS` of running out: renewed at once. */
const ranLow = (q: { state: { data?: { endsAt: number }; error: unknown } }) =>
  q.state.data && !q.state.error && q.state.data.endsAt - RENEW_BEFORE_MS <= Date.now() ? ("always" as const) : false;

function DeviceCode({ view, onAddPassword }: { view: DeviceTab; onAddPassword?: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  // Each tab its own sign-in: one traded on the phone leaves the computer's code standing.
  const code = useQuery({
    queryKey: [...keys.phoneSignIn, view],
    // When it runs out by this computer's clock, counted from its arrival: the server's clock may differ.
    queryFn: async () => {
      const minted = await api.account.phoneSignIn();
      return { ...minted, endsAt: Date.now() + minted.expiresIn * 1000 };
    },
    // Outlives a switch to the other tab; the dialog drops it on close.
    gcTime: 3 * 60_000,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // Renewed before it runs out. A hidden browser tab or dialog tab skips the timer, so coming back renews a code
    // that ran low meanwhile; after a failed renewal, "Tentar de novo" takes over.
    refetchInterval: (q) =>
      q.state.data && !q.state.error ? Math.max(1000, q.state.data.endsAt - RENEW_BEFORE_MS - Date.now()) : false,
    refetchOnWindowFocus: ranLow,
    refetchOnMount: ranLow,
  });
  const now = useNow(code.isSuccess);

  // A server only its own computer answers at (the desktop app's, with access from other devices off): no code
  // would open on another device, so the way to turn that access on instead. A code whose address is this computer's
  // own says the same.
  const localOnly =
    (code.error instanceof ApiError && code.error.code === "phone.local_only") ||
    (code.data !== undefined && isLoopback(code.data.server));
  if (localOnly)
    return (
      <LocalOnlyNote
        text={t(view === "phone" ? "openOnPhone.localOnly" : "openOnPhone.localOnlyComputer")}
        how={t("openOnPhone.localOnlyHow")}
      />
    );

  if (code.isError) {
    // Past the hourly cap a retry fails the same way: when a new one can be made, and no button.
    const limited = deviceSignInLimitText(t, code.error);
    return (
      <div className="stack-4" style={{ gap: 12 }}>
        <Alert>{limited ?? t("openOnPhone.failed")}</Alert>
        {!limited && <Button onClick={() => void code.refetch()}>{t("common.retry")}</Button>}
      </div>
    );
  }

  const validFor = code.data && (
    <span className="small muted">
      {t("openOnPhone.validFor", { time: formatTimeLeft(Math.max(0, code.data.endsAt - now)) })}
    </span>
  );
  if (view === "computer") return <ComputerCode data={code.data} validFor={validFor} onAddPassword={onAddPassword} />;
  return <PhoneCode data={code.data} validFor={validFor} />;
}

function PhoneCode({ data, validFor }: { data: PhoneSignIn | undefined; validFor: ReactNode }) {
  const { t } = useTranslation();
  const stores = usePhoneStores();
  const server = data?.server ?? "";
  return (
    <div className="phone-code">
      {/* The square keeps its place while the code is made, with the spinner in it (a tailnet can take a moment). */}
      <div className="phone-code__qr" data-loading={!data || undefined}>
        {data ? (
          <QrCode text={connectLink(data.server, { token: data.token })} label={t("openOnPhone.qr")} />
        ) : (
          <PixelSpinner size={24} label={t("openOnPhone.making")} />
        )}
      </div>
      {validFor}
      <ol className="machine-pair__steps small">
        <li>
          {/* Where this server offers no iPhone app yet, the App Store stays there, disabled, with "Coming soon". */}
          <span className="phone-code__step">
            <span>{t("openOnPhone.stepApp")}</span>
            <span className="row">
              {!stores.some((s) => s.mark === "apple") && (
                <Button size="sm" disabled>
                  {t("openOnPhone.appStore")}
                  <span className="small muted">{t("common.soon")}</span>
                </Button>
              )}
              {stores.map((s) => (
                <Button key={s.id} asChild size="sm">
                  <a href={s.href} target="_blank" rel="noopener noreferrer">
                    <ProviderLogo id={s.mark} size="xs" />
                    {t(`appsDownload.${s.id}`)}
                  </a>
                </Button>
              ))}
            </span>
          </span>
        </li>
        {isTailnet(server) && (
          <li>
            {/* One grid cell: loose, each link would take the next cell, the number's narrow column. */}
            <span>
              {t("openOnPhone.stepTailscale")}{" "}
              <a className="ac-link" href={TAILSCALE_STORES.appStore} target="_blank" rel="noreferrer">
                {t("openOnPhone.appStore")}
              </a>
              {" · "}
              <a className="ac-link" href={TAILSCALE_STORES.googlePlay} target="_blank" rel="noreferrer">
                {t("openOnPhone.googlePlay")}
              </a>
            </span>
          </li>
        )}
        <li>{t("openOnPhone.stepScan")}</li>
      </ol>
      <span className="small muted phone-code__note">{t("openOnPhone.private")}</span>
    </div>
  );
}

/**
 * Another computer: the code to type at "Have a code?" on this server's sign-in page (the desktop app there loads the
 * same page), or the link to open there. A server older than the code shows the link alone.
 */
function ComputerCode({
  data,
  validFor,
  onAddPassword,
}: {
  data: PhoneSignIn | undefined;
  validFor: ReactNode;
  onAddPassword?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [copied, copy] = useCopied();
  const me = qc.getQueryData<Me | null>(keys.me);
  if (!data)
    return (
      <div className="phone-code">
        <PixelSpinner size={24} label={t("openOnPhone.making")} />
      </div>
    );
  const link = signInLink(data.server, data.token);
  return (
    <div className="phone-code">
      {data.code && <span className="phone-code__code">{data.code}</span>}
      {validFor}
      <ol className="machine-pair__steps small">
        <li>
          <span>
            <Trans
              i18nKey="openOnPhone.stepOpen"
              values={{ server: serverHost(data.server) }}
              components={{ b: <b /> }}
            />
          </span>
        </li>
        <li>{data.code ? t("openOnPhone.stepCode", { ask: t("auth.code.ask") }) : t("openOnPhone.stepLink")}</li>
      </ol>
      <Button block onClick={() => copy("link", link)}>
        <SwapLabel
          icon="copy"
          altIcon="check"
          label={t("members.copyLink")}
          alt={t("common.copied")}
          showAlt={copied === "link"}
        />
      </Button>
      <span className="small muted phone-code__note">{t("openOnPhone.privateComputer")}</span>
      {onAddPassword && me?.user.hasPassword === false && (
        <span className="small muted phone-code__note">
          <Trans
            i18nKey="openOnPhone.passwordNudge"
            components={{ a: <button type="button" className="ac-link" onClick={onAddPassword} /> }}
          />
        </span>
      )}
    </div>
  );
}
