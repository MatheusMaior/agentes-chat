import { Alert, Button, Field, FormActions, FormStack, Input, Locked, OptionList } from "@agenteschat/ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PublicServer } from "./PublicDrive";
import "./public-drive.css";

/** The first page of the address that serves public links: what is there, and Report. */
export function PublicHome({ server }: { server: PublicServer }) {
  const { t } = useTranslation();
  return (
    <main className="public-drive">
      <div className="public-drive--center">
        <h1 className="public-drive__words">{t("publicLink.home", { product: server.product })}</h1>
        {server.report && (
          <Button asChild>
            <a href="/report">{t("publicLink.report")}</a>
          </Button>
        )}
      </div>
    </main>
  );
}

/** The server's own choices (`DRIVE_REPORT_REASONS`). */
const REASONS = ["deceptive", "malware", "illegal", "other"] as const;
type Reason = (typeof REASONS)[number];

/** What stays of the form once sent. The button that had the focus is gone, so the thanks take it and are read out. */
export function ReportSent() {
  const { t } = useTranslation();
  const words = useRef<HTMLParagraphElement>(null);
  useEffect(() => words.current?.focus(), []);
  return (
    <main className="public-drive">
      <div className="public-drive__form">
        <div className="public-drive__fields">
          <h1>{t("publicLink.reportTitle")}</h1>
          <p ref={words} tabIndex={-1} className="public-drive__sent">
            {t("publicLink.reportSent")}
          </p>
        </div>
      </div>
    </main>
  );
}

/** A visitor's report of one link, sent once, with no account. `link`: the address they came from, already filled in. */
export function ReportForm({ link: from }: { link: string }) {
  const { t } = useTranslation();
  const [link, setLink] = useState(from);
  const [reason, setReason] = useState<Reason | "">("");
  const [details, setDetails] = useState("");
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const [failed, setFailed] = useState<number | null>(null);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setState("sending");
    setFailed(null);
    // The page's own policy sends no referrer, and some browsers then hide the origin the server checks.
    const status = await fetch("/report", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link, reason, details: details.trim() || undefined, email: email.trim() || undefined }),
    }).then(
      (response) => response.status,
      () => 0,
    );
    setState(status === 204 ? "sent" : "writing");
    if (status !== 204) setFailed(status);
  };
  if (state === "sent") return <ReportSent />;
  return (
    <main className="public-drive">
      <form className="public-drive__form" onSubmit={send}>
        <div className="public-drive__fields">
          <h1>{t("publicLink.reportTitle")}</h1>
          <Locked when={state === "sending"}>
            <FormStack>
              <Field
                label={t("publicLink.reportLink")}
                error={failed === 404 ? t("publicLink.unavailable") : undefined}
              >
                <Input
                  required
                  value={link}
                  maxLength={2048}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setLink(e.target.value)}
                />
              </Field>
              <Field label={t("publicLink.reportWhat")} group>
                <OptionList<Reason | "">
                  aria-label={t("publicLink.reportWhat")}
                  value={reason}
                  onValueChange={setReason}
                  options={REASONS.map((value) => ({ value, title: t(`publicLink.reportReasons.${value}`) }))}
                />
              </Field>
              <Field label={t("publicLink.reportDetails")}>
                <Input
                  value={details}
                  maxLength={500}
                  autoComplete="off"
                  onChange={(e) => setDetails(e.target.value)}
                />
              </Field>
              <Field label={t("publicLink.reportEmail")}>
                <Input
                  type="email"
                  value={email}
                  maxLength={120}
                  autoComplete="email"
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              {failed !== null && failed !== 404 && (
                <Alert>{t(failed === 429 ? "common.tooMany" : "common.unknownError")}</Alert>
              )}
              <FormActions>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!reason || !link.trim()}
                  loading={state === "sending"}
                >
                  {t("publicLink.reportSend")}
                </Button>
              </FormActions>
            </FormStack>
          </Locked>
        </div>
      </form>
    </main>
  );
}
