import type { keyRefusal } from "@agenteschat/client/lib/errors";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { OpenPage } from "./AddAccountFlow";

/**
 * What connecting came to, as a screen of its own under the sky (ADR 0160, addendum of 2026-12-13): the lines under the
 * dialog's title, then what to do with it. The sky says it too: day and the team up once the AI thinks, the night and a
 * broken trail when the provider refused the key.
 */
export function ConnectResult({
  failed = false,
  lines,
  children,
}: {
  failed?: boolean;
  lines: readonly string[];
  children?: ReactNode;
}) {
  return (
    <div className="ai-turn connect-result" role={failed ? "alert" : "status"}>
      {lines.map((line) => (
        <span key={line} className="ai-turn__help">
          {line}
        </span>
      ))}
      {children}
    </div>
  );
}

/**
 * A key its provider refused on its test call, nothing kept: why, in the provider's words too, and its page that fixes
 * it (a new key, credit). Trying again is the dialog's footer.
 */
export function RefusedKey({ refusal }: { refusal: NonNullable<ReturnType<typeof keyRefusal>> }) {
  const { t } = useTranslation();
  return (
    <ConnectResult failed lines={[refusal.text]}>
      {refusal.href && (
        <span className="ac-acts">
          <OpenPage href={refusal.href}>{t("aiAccounts.add.openKeys", { site: refusal.site })}</OpenPage>
        </span>
      )}
    </ConnectResult>
  );
}
