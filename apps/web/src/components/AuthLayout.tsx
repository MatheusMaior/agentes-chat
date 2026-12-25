import { type HostLook, useAuthConfig } from "@agenteschat/client";
import { DOCS_SITE } from "@agenteschat/i18n/docs";
import { type AgentState, Button, type Expression, Logo } from "@agenteschat/ui";
import { hasLightInk } from "@agenteschat/ui/org-logo";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AuthHorizon } from "@/components/Sky";
import { useWorkspaceAccent } from "@/lib/theme";
import { LanguageSelect } from "./LanguageSelect";
import "./auth.css";

/**
 * Sign in, sign up and new password: one calm question at a time in a narrow
 * column, the logo on top, the language beside it (signed out: the next sign-in sends it) and the sky's horizon at
 * the bottom. `languages={false}` for a signed-in screen in that look, already in the person's language, or one with a
 * language control of its own (`corner`).
 */
export function AuthShell({
  children,
  languages = true,
  corner,
}: {
  children: ReactNode;
  languages?: boolean;
  /** A quiet control beside the language (which server, on the web's Cloud). */
  corner?: ReactNode;
}) {
  // A registered host (ADR 0194): its look in place of the product's, here only.
  const host = useAuthConfig().data?.host ?? null;
  return (
    <AuthFrame host={host} languages={languages} corner={corner}>
      {children}
    </AuthFrame>
  );
}

/** `AuthShell`'s look for a known `host` (null: the product's own), asking the server nothing. */
export function AuthFrame({
  host = null,
  languages = true,
  corner,
  children,
}: {
  host?: HostLook | null;
  languages?: boolean;
  corner?: ReactNode;
  children: ReactNode;
}) {
  const col = useRef<HTMLElement>(null);
  const logo = useRef<HTMLSpanElement>(null);
  const lang = useRef<HTMLSpanElement>(null);
  const { t } = useTranslation();
  return (
    <div className={host ? "auth auth--host" : "auth"}>
      {/* Signed out only: a `languages={false}` screen shows inside a workspace, whose shell paints its own accent. */}
      {host && languages && <HostAccent accent={host.accent} />}
      <AuthHorizon clear={() => [col.current, logo.current, lang.current]} />
      <span className="auth__logo" ref={logo}>
        {host ? <HostLockup host={host} /> : <Logo size={24} />}
      </span>
      {(languages || corner) && (
        <span className="auth__lang" ref={lang}>
          {corner}
          {languages && <LanguageSelect signedIn={false} align="end" />}
        </span>
      )}
      <main className="auth__col" ref={col}>
        {children}
        {host?.poweredBy && (
          <p className="auth__powered">
            <a className="ac-link" href={DOCS_SITE}>
              {t("auth.poweredBy")}
            </a>
          </p>
        )}
      </main>
    </div>
  );
}

/** A registered host's accent on the document while a page before sign-in shows (`useWorkspaceAccent`). */
function HostAccent({ accent }: { accent: string | null }) {
  useWorkspaceAccent(accent);
  return null;
}

/** A registered host's logo, or its name alone in the heading face when it has none. */
function HostLockup({ host }: { host: HostLook }) {
  return host.logoUrl ? (
    <img
      className="auth__host-logo"
      src={host.logoUrl}
      alt={host.name}
      data-ink={hasLightInk(host.logoUrl) ? "light" : undefined}
    />
  ) : (
    <span className="auth__host-name">{host.name}</span>
  );
}

/** The page speaking: agentes.chat's face, then one title and one line under it, coming in again as the title changes. */
export function AuthSays({
  title,
  lead,
  mark,
  state,
  expression,
  id,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  /** The official mark of the app the page is about, before the title. */
  mark?: ReactNode;
  state?: AgentState;
  expression?: Expression;
  /** What makes it a new thing said, when the title alone doesn't. */
  id?: string;
  /** What the question is about, in the bubble under the words. */
  children?: ReactNode;
}) {
  return (
    <header className="auth__ask">
      <AgentAvatar name="agentes.chat" size="lg" state={state} expression={expression} />
      <div className="auth__bubble" key={id ?? String(title)} aria-live="polite">
        <h1 className={mark ? "auth__title ac-iconline" : "auth__title"}>
          {mark}
          {title}
        </h1>
        {lead && <p className="auth__lead">{lead}</p>}
        {children}
      </div>
    </header>
  );
}

/** The way on from a page that ended, with nothing left to do on it. `t`: the page's own language, when it has one. */
export function OpenAgentesButton({ t: pageT }: { t?: TFunction }) {
  const { t } = useTranslation();
  return (
    <Button asChild variant="primary" size="lg" block>
      <Link to="/">{(pageT ?? t)("linkErrors.action.open")}</Link>
    </Button>
  );
}
