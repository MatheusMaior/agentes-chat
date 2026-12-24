import type { AppAccess, AppConsent } from "@agenteschat/client";
import { useAppConsent, useDecideAppConsent } from "@agenteschat/client";
import { type ConsentError, consentErrorOf, defaultWorkspace, requestedAccess } from "@agenteschat/client/lib/apps";
import { workspaceLabel, workspaceNotes } from "@agenteschat/client/lib/deletion";
import { joinSentences } from "@agenteschat/client/lib/format";
import { signInPath } from "@agenteschat/client/lib/guards";
import { PRESET_LOOK } from "@agenteschat/client/lib/onboarding";
import { visibleText } from "@agenteschat/client/lib/text";
import { isAppLocale } from "@agenteschat/i18n/locale";
import {
  Alert,
  Button,
  Card,
  DAWN_MS,
  EmptyState,
  Field,
  HintLine,
  type IconName,
  Locked,
  OptionList,
  Select,
  useDawn,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AppMark } from "@/components/AiApps";
import { CenteredLayout } from "@/components/AuthLayout";
import { TeamScene, Trail } from "@/components/arrival/TeamScene";
import { LoadingLine } from "@/components/Loading";
import { signOutByHand } from "@/hooks/useSignOut";
import { DEFAULT_LOCALE, type LocaleCode, locales, TYPED_VALUES, usePageT } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import "@/components/ai-apps.css";

/** How long "Pronto" shows before the browser goes back to the app: the sky turns to day and the team wakes first. */
export const LEAVE_MS = DAWN_MS + 400;

/** The agents a new workspace starts with, drawn by their looks alone: this page is outside any workspace. */
const CONSENT_TEAM = (["theo", "ada", "lia"] as const).map((id) => ({
  id,
  name: id[0]?.toUpperCase() + id.slice(1),
  appearance: PRESET_LOOK[id],
}));

/** The states that take the whole card; a paused or lost workspace is said under the picker instead. */
type PageError = Exclude<ConsentError, "workspace_paused" | "not_member">;
const isPageError = (e: ConsentError): e is PageError => e !== "workspace_paused" && e !== "not_member";

type Outcome = { kind: "allowed"; app: string | null; to: string } | { kind: "denied"; to: string } | null;

/**
 * `/autorizar?req=` (ADR 0119): an AI app asks to act as this person. The page says who asks (a site by its address,
 * never by what it says of itself unless verified; a program on this computer by its name, with where it runs), the
 * workspace and the access, each option with its one line and "never more than you" behind an ⓘ, and Permitir or Cancelar. Either way the browser goes back to the app once:
 * an app's own scheme (`cursor://`) leaves this page open on its last state. `?erro=` is the server's refusal before
 * there was a request to show. The language switch here is for this page only.
 */
export function AuthorizePage({ requestId, error }: { requestId: string; error: PageError | null }) {
  const { i18n } = useTranslation();
  const [lang, setLang] = useState<LocaleCode>(isAppLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE);
  const t = usePageT(lang);
  return (
    <CenteredLayout narrow>
      <div lang={lang} className="consent-page">
        {error || !requestId ? (
          <ConsentErrorCard t={t} error={error ?? "expirado"} />
        ) : (
          <Consent t={t} requestId={requestId} />
        )}
        <div className="consent__lang">
          <Select
            size="sm"
            aria-label={t("shell.language")}
            value={lang}
            onValueChange={(v) => setLang(v as LocaleCode)}
            options={locales.map((l) => ({ value: l.code, label: l.label }))}
          />
        </div>
      </div>
    </CenteredLayout>
  );
}

/** A refusal's mark: a stop for what won't go, time for what waits, and a retry for a server out of reach for now. */
const ERROR_ICONS: Partial<Record<PageError, IconName>> = {
  expirado: "waiting",
  muitas_tentativas: "clock",
  indisponivel: "refresh",
};

function ConsentErrorCard({ t, error, onRetry }: { t: TFunction; error: PageError; onRetry?: () => void }) {
  const text = t(`apps.consent.error.${error}Text`);
  return (
    <Card padded as="div" className="consent">
      <EmptyState
        icon={ERROR_ICONS[error] ?? "block"}
        title={t(`apps.consent.error.${error}`)}
        actions={
          error === "indisponivel" && onRetry ? (
            <Button onClick={onRetry}>{t("common.retry")}</Button>
          ) : (
            // A stale link or a refused app: a way into agentes.chat itself.
            <Link to="/" className="ac-link small">
              {t("apps.consent.goHome")}
            </Link>
          )
        }
      >
        {error === "app_desconhecido" ? (
          // How to clear it differs in each app: the steps wait behind the ⓘ.
          <HintLine
            name={t("common.about", { label: t("apps.consent.error.app_desconhecido") })}
            hint={t("apps.consent.error.app_desconhecidoHow")}
          >
            {text}
          </HintLine>
        ) : (
          text
        )}
      </EmptyState>
    </Card>
  );
}

function Consent({ t, requestId }: { t: TFunction; requestId: string }) {
  const consent = useAppConsent(requestId);
  const decide = useDecideAppConsent(requestId);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [failed, setFailed] = useState<ConsentError | null>(null);
  const left = useRef(false);
  // Once, whatever renders after: an app's own scheme leaves this page loaded, and a second go would open it again.
  useEffect(() => {
    if (!outcome || left.current) return;
    const timer = setTimeout(
      () => {
        left.current = true;
        window.location.assign(outcome.to);
      },
      outcome.kind === "allowed" ? LEAVE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [outcome]);

  if (outcome && consent.data) {
    const allowed = outcome.kind === "allowed";
    return (
      <Card padded as="div" className="consent">
        <ConsentBand client={consent.data.request.client} allowed={allowed} />
        <div className="consent__outcome" role="status">
          <h1 className="consent__title">{t(allowed ? "apps.consent.doneTitle" : "apps.consent.cancelledTitle")}</h1>
          <span className="muted">
            {outcome.kind === "denied"
              ? t("apps.consent.cancelled")
              : outcome.app
                ? t("apps.consent.done", { app: outcome.app })
                : t("apps.consent.doneNameless")}
          </span>
        </div>
      </Card>
    );
  }
  const loadError = consent.isError ? consentErrorOf(consent.error) : null;
  if (loadError) {
    return (
      <ConsentErrorCard
        t={t}
        error={isPageError(loadError) ? loadError : "indisponivel"}
        onRetry={() => void consent.refetch()}
      />
    );
  }
  if (failed && isPageError(failed)) return <ConsentErrorCard t={t} error={failed} onRetry={() => setFailed(null)} />;
  if (!consent.data) {
    return (
      <Card padded as="div" className="consent" aria-busy="true">
        <span className="small muted">{t("apps.consent.loading")}</span>
        <LoadingLine width={260} />
        <LoadingLine width={200} />
      </Card>
    );
  }
  if (consent.data.workspaces.length === 0) {
    return (
      <Card padded as="div" className="consent">
        <EmptyState
          icon="home"
          title={t("apps.consent.error.noWorkspace")}
          actions={
            <Button asChild variant="primary">
              <Link to="/onboarding">{t("apps.consent.error.createWorkspace")}</Link>
            </Button>
          }
        >
          {t("apps.consent.error.noWorkspaceText")}
        </EmptyState>
      </Card>
    );
  }
  return (
    <ConsentForm
      t={t}
      consent={consent.data}
      busy={decide.isPending}
      inlineError={failed === "workspace_paused" || failed === "not_member" ? failed : null}
      onDecide={(input, app) =>
        decide.mutate(input, {
          onSuccess: ({ redirectTo }) =>
            setOutcome(
              input.decision === "allow"
                ? { kind: "allowed", app, to: redirectTo }
                : { kind: "denied", to: redirectTo },
            ),
          onError: (err) => {
            const e = consentErrorOf(err);
            setFailed(e);
            // The picker then marks the workspace paused, as the alert under it says.
            if (e === "workspace_paused") void consent.refetch();
          },
        })
      }
      onPick={() => setFailed(null)}
    />
  );
}

/**
 * What the app calls itself, for "Pode voltar ao {app}" and "via {app}": Cursor and a program are named so. Null: a
 * program on this computer that gave no name, which those lines then leave out.
 */
const shownName = (c: AppConsent["request"]["client"]) =>
  c.displayKind === "app_scheme" ? "Cursor" : c.name || c.host || null;

function ConsentForm({
  t,
  consent,
  busy,
  inlineError,
  onDecide,
  onPick,
}: {
  t: TFunction;
  consent: AppConsent;
  busy: boolean;
  inlineError: "workspace_paused" | "not_member" | null;
  onDecide: (input: { decision: "allow" | "deny"; orgId?: string; access?: AppAccess }, app: string | null) => void;
  onPick: () => void;
}) {
  const auth = useAuth();
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  const client = consent.request.client;
  const [orgId, setOrgId] = useState(() => defaultWorkspace(consent));
  const [access, setAccess] = useState<AppAccess>(() => requestedAccess(consent));
  // Whole, as the server keeps it (64 characters at most): the title and its line wrap it, never cut it.
  const name = client.name.trim();
  const app = shownName(client);
  // A site is named by its address. A program on this computer goes by the name it gives, with where it runs under it:
  // nothing could confirm that name, and only a program already on this computer can receive the code.
  const title =
    client.displayKind === "https" ? "https" : client.displayKind === "loopback" && !name ? "loopback" : "named";
  const bold =
    title === "https"
      ? (client.host ?? "")
      : title === "loopback"
        ? t("apps.consent.thisComputer")
        : client.displayKind === "app_scheme"
          ? "Cursor"
          : name;
  const canWrite = consent.request.access.requested.includes("write");
  const canManage = consent.request.access.requested.includes("manage");
  const accessOptions = [
    ...(canManage
      ? [{ value: "manage" as const, title: t("apps.consent.manage"), description: t("apps.consent.manageHelp") }]
      : []),
    ...(canWrite
      ? [{ value: "write" as const, title: t("apps.consent.write"), description: t("apps.consent.writeHelp") }]
      : []),
    { value: "read" as const, title: t("apps.consent.read"), description: t("apps.consent.readHelp") },
  ];
  const only = consent.workspaces.length === 1 ? consent.workspaces[0] : null;
  // Every workspace paused (on hold until billing is paid, say): Permitir can't be pressed, so the page says why.
  const nonePickable = !defaultWorkspace(consent);
  const chosenPaused = consent.workspaces.some((w) => w.id === orgId && w.paused);
  const notes = workspaceNotes(t, i18n.language, consent.workspaces);
  // One being deleted is paused too, and its note says the rest. The only one, paused, is said so by the alert under it.
  const named = (w: AppConsent["workspaces"][number]) =>
    workspaceLabel(
      w.paused && !w.deletion && !(only && nonePickable) ? t("apps.consent.paused", { name: w.name }) : w.name,
      notes.get(w.id),
    );
  return (
    <Card padded as="div" className="consent">
      <ConsentBand client={client} allowed={false} />
      <form
        className="consent"
        onSubmit={(e) => {
          e.preventDefault();
          if (orgId && !busy) onDecide({ decision: "allow", orgId, access }, app);
        }}
      >
        <Locked when={busy}>
          <div className="consent__app">
            <div className="consent__names">
              <h1 className="consent__title">
                <Trans
                  t={t}
                  i18nKey={`apps.consent.title.${title}`}
                  values={{ name: bold }}
                  components={{ b: <b /> }}
                  {...TYPED_VALUES}
                />
              </h1>
              {secondLine(t, client, name) && <span className="small muted">{secondLine(t, client, name)}</span>}
            </div>
          </div>
          {client.reservedNameWarning && <Alert>{t("apps.consent.reservedName")}</Alert>}
          {/* One workspace is no choice: its name joins the account's line. */}
          <p className="consent__account small muted">
            {only && <b className="consent__workspace">{named(only)}</b>}
            <span>{consent.account.email}</span>
            <button
              type="button"
              className="ac-link"
              onClick={async () => {
                await signOutByHand(auth, qc);
                // `add`: the sign-in shows even when another of the browser's accounts is the one in now (ADR 0183).
                window.location.assign(`${signInPath(window.location.pathname + window.location.search)}&add=1`);
              }}
            >
              {t("apps.consent.switchAccount")}
            </button>
          </p>
          {!only && (
            <Field label={t("apps.consent.workspace")} id="consent-org">
              <Select
                value={orgId}
                onValueChange={(v) => {
                  setOrgId(v);
                  onPick();
                }}
                options={consent.workspaces.map((w) => ({
                  value: w.id,
                  label: named(w),
                  disabled: w.paused,
                }))}
                // Every one paused: none can be picked, and the box says which there is instead of nothing.
                placeholder={nonePickable && consent.workspaces[0] ? named(consent.workspaces[0]) : undefined}
              />
            </Field>
          )}
          {inlineError && <Alert>{t(`apps.consent.error.${inlineError}`)}</Alert>}
          {!inlineError && nonePickable && (
            <Alert>
              {t(only ? "apps.consent.error.onlyPaused" : "apps.consent.error.allPaused")}{" "}
              <Link
                to="/org/$orgId"
                params={{ orgId: only?.id ?? consent.workspaces[0]?.id ?? "" }}
                className="ac-link"
              >
                {t("apps.consent.error.openWorkspace")}
              </Link>
            </Alert>
          )}
          {/* Every workspace paused: nothing can be allowed, so the alert is all there is to read before Cancel. */}
          {!nonePickable && (
            <>
              {/* One access asked for is no choice: its title and line, not a lone selected card. */}
              {accessOptions.length === 1 ? (
                <div className="consent__only">
                  <span>{accessOptions[0]?.title}</span>
                  <span className="small muted">{accessOptions[0]?.description}</span>
                </div>
              ) : (
                <OptionList
                  aria-label={t("apps.tokens.access")}
                  value={access}
                  onValueChange={setAccess}
                  options={accessOptions}
                />
              )}
              <p className="consent__never small muted">
                <HintLine
                  name={t("common.about", { label: t("apps.consent.neverLine") })}
                  hint={joinSentences(
                    t,
                    t("apps.consent.neverApprove"),
                    t("apps.consent.neverSettings"),
                    t("apps.consent.neverHidden"),
                  )}
                >
                  {t("apps.consent.neverLine")}
                </HintLine>
              </p>
              {/* A program on this computer by its name: any program here could start this with that name (the MCP
                  spec's localhost redirect risk), so the line names the one the person should have just used. Where
                  the browser goes back is said once: Cursor's line under the title says where in words, and an
                  address shown above isn't repeated (the spec asks for the redirect's host on this page). */}
              <p className="consent__note small muted">
                {joinSentences(
                  t,
                  client.displayKind === "loopback" && name
                    ? t("apps.consent.startedIn", { app: name })
                    : t("apps.consent.startedNow"),
                  client.displayKind !== "app_scheme" && client.returnsTo !== client.host
                    ? t("apps.consent.returnsTo", { place: visibleText(client.returnsTo) })
                    : null,
                )}
              </p>
            </>
          )}
          <div className="consent__actions">
            <Button type="button" disabled={busy} onClick={() => onDecide({ decision: "deny" }, app)}>
              {t("apps.consent.cancel")}
            </Button>
            {!nonePickable && (
              <Button type="submit" variant="primary" loading={busy} disabled={busy || !orgId || chosenPaused}>
                {t("apps.consent.allow")}
              </Button>
            )}
          </div>
        </Locked>
      </form>
    </Card>
  );
}

/**
 * The card's band: the team asleep on the night sky and the app's mark on its plate, pixels walking between them. On
 * Permitir the sky turns to day and the team wakes. The mark follows `appMark`: a program gets the computer, and only
 * a verified app its brand.
 */
function ConsentBand({ client, allowed }: { client: AppConsent["request"]["client"]; allowed: boolean }) {
  // The "Done" card mounts its own band: it starts at night for one frame, so the dawn plays rather than jumps.
  const [lit, setLit] = useState(false);
  useEffect(() => setLit(allowed), [allowed]);
  const day = useDawn(lit);
  return (
    <div className="consent__band">
      <TeamScene agents={CONSENT_TEAM} asleep={!lit} day={day} expression={lit ? "happy" : undefined}>
        <Trail from={0} state={lit ? "done" : "walk"} />
        <span className="team-scene__mark">
          <AppMark app={{ ...client, name: shownName(client) ?? "" }} size="tile" />
        </span>
      </TeamScene>
    </div>
  );
}

/** The line under the title: where a verified app proved itself, where a program runs, or what a site says it is. */
function secondLine(t: TFunction, client: AppConsent["request"]["client"], name: string) {
  if (client.displayKind === "verified")
    return client.host ? t("apps.consent.second.verified", { host: client.host }) : null;
  if (client.displayKind === "app_scheme") return t("apps.consent.second.app_scheme");
  if (!name) return null;
  return client.displayKind === "loopback"
    ? t("apps.consent.second.loopback")
    : t("apps.consent.second.https", { name });
}
