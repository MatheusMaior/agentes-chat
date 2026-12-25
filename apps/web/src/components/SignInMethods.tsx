import { type SignInMethod, useSignIns, useUnlinkSignIn } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { SIGN_IN_NAMES, signInStatus } from "@agenteschat/client/lib/sign-ins";
import { Button, Card, CardHeader, SettingRow, SettingRows } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { useLinkGitHub } from "@/components/GitHubAppPanel";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SocialMark } from "@/components/SocialButtons";
import { useToast } from "@/lib/toast";

/**
 * Sua conta › Formas de entrar: each provider the account is linked to, or that this server lets it link, with Link or
 * Unlink. GitHub links through the server's GitHub App where it has one (any GitHub account, and it is what lets the
 * person's comments on GitHub wake agents); the others through their own sign-in, with the same email. The last way in
 * never unlinks (`sign_in.last`, said by the server).
 */
export function SignInMethods() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const auth = useAuth();
  const toast = useToast();
  const list = useSignIns();
  const unlink = useUnlinkSignIn();
  const linkGitHub = useLinkGitHub();
  const providers = list.data?.providers ?? [];
  const failed = list.isError && !list.data;
  if (providers.length === 0 && !failed) return null;
  const page = `/org/${org.id}/settings/account`;
  const link = (p: SignInMethod) => {
    if (p.link === "app") return linkGitHub.run(page);
    void auth.linkSocial(p.id, `${page}?signin_link=linked`, `${page}?signin_link_error=social`).then((r) => {
      if (!r.ok) toast.show(t("oauthReturn.failed"), "error");
    });
  };
  return (
    <Card aria-labelledby="account-sign-ins">
      <CardHeader id="account-sign-ins" title={t("signIns.title")} />
      {failed && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      <SettingRows>
        {providers.map((p) => {
          const provider = SIGN_IN_NAMES[p.id];
          return (
            <SettingRow
              key={p.id}
              id={`account-sign-in-${p.id}`}
              lead={<SocialMark provider={p.id} />}
              title={provider}
              status={signInStatus(t, p)}
            >
              {p.linked ? (
                <Button
                  size="sm"
                  aria-label={t("signIns.unlinkName", { provider })}
                  disabled={unlink.isPending}
                  onClick={() =>
                    unlink.mutate(p.id, {
                      onSuccess: () => toast.show(t("signIns.unlinked", { provider })),
                      onError: (error) => toast.show(errorText(t, error), "error"),
                    })
                  }
                >
                  {t("signIns.unlink")}
                </Button>
              ) : p.link ? (
                <Button
                  size="sm"
                  aria-label={t("signIns.linkName", { provider })}
                  disabled={linkGitHub.pending}
                  onClick={() => link(p)}
                >
                  {t("signIns.link")}
                </Button>
              ) : undefined}
            </SettingRow>
          );
        })}
      </SettingRows>
      {linkGitHub.dialog}
    </Card>
  );
}
