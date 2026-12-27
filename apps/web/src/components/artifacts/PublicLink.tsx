import { type DriveLinkTarget, useDriveLink } from "@agenteschat/client";
import { errorText, knownErrorText, restrictionLine } from "@agenteschat/client/lib/errors";
import { clockHour } from "@agenteschat/client/lib/format";
import { Button, Dialog, DialogFooter, Icon, Input, Locked, Skeleton, SkeletonGroup, Switch } from "@agenteschat/ui";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { useSaid, useToast } from "@/lib/toast";
import "./public-link.css";

/** Publishing is a separate action. Saving the workspace access list never publishes anything. */
export function PublicLink({ artifactId }: DriveLinkTarget) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { said, say, unsay } = useSaid<"created" | "changed" | "revoked" | "copied">();
  const copied = said?.text === "copied";
  const [revoking, setRevoking] = useState(false);
  const switchId = useId();
  const address = useRef<HTMLInputElement>(null);
  const { inspection, pending, publicUrl, neverExpires, setNeverExpires, publish, renew, revoke } = useDriveLink(
    org.id,
    { artifactId },
    {
      onSuccess: (event) => say(event),
      onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
    },
  );
  const data = inspection.data;
  const link = data?.link;
  const ended = data?.ended && restrictionLine(t, "drive.link_ended", data.ended);
  const copy = () =>
    copyText(
      publicUrl,
      () => say("copied"),
      () => {
        unsay();
        address.current?.focus();
        address.current?.select();
        toast.show(t("publicLink.manualCopy"), "info");
      },
    );
  return (
    <section className="public-link" aria-label={t("publicLink.title")}>
      <span className="ac-visually-hidden" role="status">
        {said && t(`publicLink.${said.text}`)}
      </span>
      <Locked when={pending !== null}>
        <div className="public-link__heading">
          <strong>
            <Icon name="globe" size={20} />
            {t("publicLink.title")}
          </strong>
          {!inspection.isError && data && !ended && (
            <label htmlFor={switchId}>
              {t("publicLink.never")}
              <Switch
                id={switchId}
                checked={neverExpires}
                onCheckedChange={setNeverExpires}
                disabled={inspection.isFetching}
              />
            </label>
          )}
        </div>
        <p>{ended ?? t("publicLink.file")}</p>
        {inspection.isError ? (
          <div role="alert">
            {knownErrorText(t, inspection.error, i18n.language) ?? t("publicLink.failed")}{" "}
            <Button variant="link" onClick={() => void inspection.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : !data ? (
          <SkeletonGroup label={t("publicLink.loading")}>
            <Skeleton height={32} />
          </SkeletonGroup>
        ) : ended ? null : link ? (
          <>
            <div className="public-link__address">
              <Input
                ref={address}
                dir="ltr"
                readOnly
                value={publicUrl}
                aria-label={t("publicLink.title")}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                iconOnly
                icon={copied ? "check" : "copy"}
                aria-label={t("publicLink.copy")}
                title={t(copied ? "publicLink.copied" : "publicLink.copy")}
                onClick={() => void copy()}
              />
            </div>
            <div className="public-link__actions">
              {link.expiresAt && (
                <span className="public-link__expiry">
                  <Icon name={said?.text === "changed" ? "check" : "clock"} size={16} />
                  {t("publicLink.expiry", {
                    when: new Date(link.expiresAt).toLocaleString(i18n.language, {
                      day: "numeric",
                      month: "short",
                      hour: clockHour(i18n.language),
                      minute: "2-digit",
                    }),
                  })}
                </span>
              )}
              <div className="public-link__buttons">
                {!neverExpires && (
                  <Button size="sm" onClick={renew} disabled={inspection.isFetching} loading={pending === "change"}>
                    {t("publicLink.renew")}
                  </Button>
                )}
                <Button size="sm" variant="danger" loading={pending === "revoke"} onClick={() => setRevoking(true)}>
                  {t("publicLink.revoke")}
                </Button>
              </div>
            </div>
          </>
        ) : (
          <div className="public-link__actions">
            <Button size="sm" onClick={publish} disabled={inspection.isFetching} loading={pending === "publish"}>
              {t(neverExpires ? "publicLink.create" : "publicLink.createDay")}
            </Button>
          </div>
        )}
      </Locked>
      <Dialog
        open={revoking}
        onOpenChange={setRevoking}
        title={t("publicLink.revokeTitle")}
        description={t("publicLink.revokeText")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setRevoking(false)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            onClick={() => {
              setRevoking(false);
              revoke();
            }}
          >
            {t("publicLink.revoke")}
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}
