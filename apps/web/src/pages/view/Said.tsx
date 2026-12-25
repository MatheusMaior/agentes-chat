import { Button } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AuthFrame, AuthSays } from "@/components/AuthLayout";
import { navigateAway } from "@/lib/navigate";

/**
 * A plain line in the sign-in screen's calm look: opening, ended, or a load that failed. `mark`: the official mark of
 * the app the page is about, before its title. With no title, only `children`: a card that says it all itself.
 */
export function Said({
  title,
  lead,
  busy,
  mark,
  children,
}: {
  title?: string;
  lead?: string;
  busy?: boolean;
  mark?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <AuthFrame languages={false}>
      <div className="auth__form">
        {title && <AuthSays title={title} lead={lead} mark={mark} state={busy ? "writing" : undefined} />}
        {children && <div className="auth__step">{children}</div>}
      </div>
    </AuthFrame>
  );
}

/** The end of a connect page: what it connected, and the way back to the chat. */
export function ConnectedSaid({ title, data }: { title: string; data: { surface: string; backUrl: string } }) {
  const { t } = useTranslation();
  return (
    <Said title={title} lead={t("surface.view.connected.lead")}>
      {data.backUrl && data.surface ? (
        <Button variant="primary" size="lg" block onClick={() => navigateAway(data.backUrl)}>
          {t("surface.view.secret.back", { surface: data.surface })}
        </Button>
      ) : undefined}
    </Said>
  );
}
