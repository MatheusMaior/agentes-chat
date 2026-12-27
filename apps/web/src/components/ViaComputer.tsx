import { ApiError, type ConnectOutcome, keys, useCompleteOAuth, useRelayArm, useRelayOpen } from "@agenteschat/client";
import type { BrandLook } from "@agenteschat/client/lib/brand-look";
import { errorText, oauthReturnText } from "@agenteschat/client/lib/errors";
import { parseRelayReturn, useRelayWatch } from "@agenteschat/client/lib/relay";
import { Alert, Button, Dialog, DialogBody, DialogFooter, Disclosure, Field, Input } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { brandCover } from "@/components/BrandArt";
import { useOrg } from "@/components/org-context";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { desktopRelays, inDesktopApp, openThisDeviceSettings } from "@/lib/desktop";
import { useToast } from "@/lib/toast";

/** How long the dialog waits for a desktop app to answer before saying none did. */
const ANSWER_MS = 5_000;
/** A sign-in's state lives 10 minutes on the server (`OAUTH_STATE_TTL_MS`). */
const STATE_MS = 10 * 60_000;
/** What a refused paste reads as: the sign-in is gone, so only a new one helps. */
const GONE = new Set([
  "oauth.link_expired",
  "oauth.link_used",
  "not_found",
  "connector.relay_gone",
  "connector.relay_url",
]);

/**
 * A sign-in through the computer (ADR 0299): the vendor sends it back only to an app on the person's computer, where
 * the agentes.chat desktop app catches it and hands it to this server. The dialog stays while the vendor's page opens in
 * a tab of its own, says which of the person's computers answered ("ready on Ana's MacBook"), offers to open it on one
 * of them from here, and takes the address the sign-in ended on when no app caught it. Coming back to it (or Check
 * again) tells the person's apps once more, for one opened since. Once the sign-in ends here, the connect flow goes on
 * (`onConnected`); how it failed is said in place, each with one way on.
 */
export function ViaComputer({
  name,
  look,
  start,
  onRestart,
  onNeither,
  onConnected,
  onClose,
}: {
  name: string;
  look: BrandLook;
  start: { authorizeUrl: string; pendingId: string };
  /** A new sign-in, the same way. */
  onRestart: () => void;
  /** The vendor refused this way too: the dialog's other ways in (an admin's own app), or why there are none. */
  onNeither: () => void;
  /** It ended here: the lists the connection comes in are being read again. */
  onConnected: (connectionId: string, outcome: ConnectOutcome) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const { devices, done } = useRelayWatch(start.pendingId);
  const complete = useCompleteOAuth(org.id);
  const openOn = useRelayOpen(org.id);
  const arm = useRelayArm(org.id);
  const inApp = inDesktopApp();
  // An app from before it caught these: the person is in it, so it needs an update, not a download.
  const oldApp = inApp && !desktopRelays();
  // No app for this system (a tablet): the address it ends on is the way, said first.
  const noBuild = useDesktopHere() === null && !inApp;
  /** Where the vendor's page was opened: this browser (no `deviceId`), or a computer whose app answered. */
  const [opened, setOpened] = useState<{ device: string; deviceId?: string } | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [asked, setAsked] = useState(0);
  const [expired, setExpired] = useState(false);
  const [pasted, setPasted] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: waits again each time the apps are asked
  useEffect(() => {
    setQuiet(false);
    const answer = setTimeout(() => setQuiet(true), ANSWER_MS);
    return () => clearTimeout(answer);
  }, [asked]);
  useEffect(() => {
    const expiry = setTimeout(() => setExpired(true), STATE_MS);
    return () => clearTimeout(expiry);
  }, []);

  const ready = devices.filter((d) => !d.busy);
  const busy = devices.filter((d) => d.busy);
  // The app it was sent to found its port taken: it opened nothing there.
  const openedBusy = busy.some((d) => d.deviceId === opened?.deviceId);
  useEffect(() => {
    if (openedBusy) setOpened(null);
  }, [openedBusy]);
  const failed = done?.error
    ? done.error === "cancelled"
      ? t("connectFlow.computer.failed", { name })
      : oauthReturnText(t, done.error)
    : null;
  const gone = expired || problem === "gone";
  // The person's apps told again: one opened or installed since the start answers now.
  const askAgain = () => {
    if (gone || failed || done || arm.isPending) return;
    arm.mutate(start.pendingId, {
      onSuccess: () => setAsked((n) => n + 1),
      onError: (error) => {
        if (error instanceof ApiError && GONE.has(error.code ?? "")) setProblem("gone");
      },
    });
  };
  const askedAgain = useRef(askAgain);
  askedAgain.current = askAgain;
  // Back from opening or installing the app: asked again while none answered.
  const none = ready.length === 0 && busy.length === 0 && !oldApp;
  useEffect(() => {
    if (!none) return;
    const back = () => askedAgain.current();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [none]);

  const finished = (connectionId: string | undefined, outcome: ConnectOutcome = "connected") => {
    if (!connectionId) return;
    void qc.invalidateQueries({ queryKey: keys.connections(org.id) });
    void qc.invalidateQueries({ queryKey: keys.customServers(org.id) });
    void qc.invalidateQueries({ queryKey: keys.access(org.id) });
    onConnected(connectionId, outcome);
  };
  const ended = done?.connectionId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it ends
  useEffect(() => finished(ended, done?.outcome), [ended]);

  const continueThere = () => {
    // Opened in the click itself, so no popup blocker stands in the way; the dialog stays.
    window.open(start.authorizeUrl, "_blank", "noopener");
    setOpened({ device: "" });
  };
  const paste = (e: FormEvent) => {
    e.preventDefault();
    // What was pasted is never said back nor kept: the code in it is good for one sign-in.
    const back = parseRelayReturn(pasted);
    if (!back) return setProblem(t("connectFlow.computer.paste.wrong", { name }));
    if ("error" in back) {
      setPasted("");
      return setProblem(t("connectFlow.computer.failed", { name }));
    }
    setProblem(null);
    complete.mutate(back, {
      onSuccess: (result) => finished(result.connectionId, result.outcome),
      onError: (error) => {
        setPasted("");
        const code = error instanceof ApiError ? error.code : undefined;
        setProblem(code && GONE.has(code) ? "gone" : errorText(t, error, i18n.language));
      },
    });
  };

  // Each computer that answered, by its name: the one whose port is taken says so beside the one that's ready.
  const status = gone ? (
    <Alert tone="neutral">{t("connectFlow.computer.expired")}</Alert>
  ) : failed ? (
    <Alert tone="neutral">{failed}</Alert>
  ) : ready.length > 0 || busy.length > 0 ? (
    <>
      {busy.map((d) => (
        <Alert key={d.deviceId} tone="neutral">
          {t("connectFlow.computer.busy", { device: d.device, name })}
        </Alert>
      ))}
      {ready.length > 0 && (
        <p className="small" role="status">
          {t("connectFlow.computer.ready", { device: ready.map((d) => d.device).join(", ") })}
          {!inApp && ` ${t("connectFlow.computer.here", { name })}`}
        </p>
      )}
    </>
  ) : noBuild ? (
    <p className="small" role="status">
      {t("connectFlow.computer.noBuild")}
    </p>
  ) : oldApp && quiet ? (
    <p className="small" role="status">
      {t("connectFlow.computer.update", { name })}{" "}
      <Button variant="ghost" size="sm" onClick={() => void openThisDeviceSettings("overview", "updates")}>
        {t("connectFlow.computer.updateAction")}
      </Button>
    </p>
  ) : quiet ? (
    <p className="small" role="status">
      {t("connectFlow.computer.notFound")}{" "}
      <a href="/download" target="_blank" rel="noreferrer">
        {t("connectFlow.computer.download")}
      </a>{" "}
      <Button variant="ghost" size="sm" loading={arm.isPending} onClick={askAgain}>
        {t("connectFlow.computer.checkAgain")}
      </Button>
    </p>
  ) : null;

  const pasteForm = (
    <form className="cflow__key" onSubmit={paste} noValidate>
      <Field
        label={t("connectFlow.computer.paste.label")}
        id="cflow-relay-paste"
        error={problem && problem !== "gone" ? problem : undefined}
        example={t("connectFlow.computer.paste.own")}
      >
        <Input
          value={pasted}
          onChange={(e) => {
            setPasted(e.target.value);
            setProblem(null);
          }}
          placeholder="http://127.0.0.1"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Button type="submit" disabled={!pasted.trim()} loading={complete.isPending}>
        {t("connectFlow.computer.paste.finish")}
      </Button>
    </form>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("connectFlow.computer.title", { name })}
      description={t("connectFlow.computer.body", { name })}
      closeLabel={t("common.close")}
      className="store-dialog cflow"
      cover={brandCover(look)}
    >
      <DialogBody className="cflow__body">
        {status}
        {opened !== null && !gone && !failed && (
          <p className="small muted" role="status">
            {opened.device
              ? t("connectFlow.computer.openedOn", { device: opened.device })
              : t("connectFlow.computer.waiting", { name })}
          </p>
        )}
        {/* No app here to catch it, or none answered: the address it ends on is the way, open at once. */}
        {noBuild || busy.length > 0 || (quiet && ready.length === 0) ? (
          pasteForm
        ) : (
          <Disclosure summary={t("connectFlow.computer.paste.open")}>{pasteForm}</Disclosure>
        )}
      </DialogBody>
      <DialogFooter
        bar
        note={
          opened !== null && !gone && !failed ? (
            <Button variant="ghost" size="sm" onClick={onNeither}>
              {t("connectFlow.computer.notWorking")}
            </Button>
          ) : undefined
        }
      >
        {gone || failed ? (
          <Button variant="primary" onClick={onRestart}>
            {t("connectFlow.computer.startAgain")}
          </Button>
        ) : (
          <>
            {/* A computer whose app answered opens it there, first; this browser's way works only where an app runs. */}
            {!inApp &&
              ready.map((d, i) => (
                <Button
                  key={d.deviceId}
                  variant={i === 0 ? "primary" : undefined}
                  loading={openOn.isPending && openOn.variables?.deviceId === d.deviceId}
                  onClick={() =>
                    openOn.mutate(
                      { pendingId: start.pendingId, authorizeUrl: start.authorizeUrl, deviceId: d.deviceId },
                      {
                        onSuccess: () => setOpened({ device: d.device, deviceId: d.deviceId }),
                        onError: (error) =>
                          error instanceof ApiError && GONE.has(error.code ?? "")
                            ? setProblem("gone")
                            : toast.show(errorText(t, error, i18n.language), "error"),
                      },
                    )
                  }
                >
                  {t("connectFlow.computer.openOn", { device: d.device })}
                </Button>
              ))}
            <Button variant={!inApp && ready.length > 0 ? undefined : "primary"} onClick={continueThere}>
              {!inApp && ready.length > 0
                ? t("connectFlow.computer.continueHere")
                : t("connectFlow.computer.continue", { name })}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
