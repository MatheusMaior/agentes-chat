/** The optional second screen of Run here. Detecting Tailscale changes the action, never the user's choice. */
import { Button } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import { accessAction } from "../../control/first-run";
import { addressForm, type LocalServerStatus, type ReachWay, type Tailnet } from "../../control/local-server";
import { ReachWayPicker } from "../../ui/reach-way";
import { Flow } from "./Flow";

const icons = { download: "download", app: "external", check: "refresh", confirm: undefined } as const;

export function Access({
  way,
  onChange,
  status,
  settled,
  onBack,
  onLocal,
  onConfirm,
}: {
  way: ReachWay;
  onChange: (way: ReachWay) => void;
  status: Pick<LocalServerStatus, "port" | "installed" | "reach">;
  /** The server is already running after a failed attempt. Only reach can change now. */
  settled: boolean;
  onBack: () => void;
  onLocal: () => void;
  onConfirm: (way: ReachWay) => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const title = useRef<HTMLHeadingElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const [tailnet, setTailnet] = useState<Tailnet | null>(null);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const action = accessAction(way, tailnet, host.platform);

  useEffect(() => {
    (address.current ?? title.current)?.focus();
  }, []);

  const confirm = () => {
    if (way.kind !== "address") return onConfirm(way);
    const form = addressForm(way.url);
    if (!form.ok) {
      setInvalid(true);
      address.current?.focus();
      return;
    }
    const chosen = { kind: "address", url: form.url } as const;
    onChange(chosen);
    onConfirm(chosen);
  };

  const next = async () => {
    if (action === "confirm") return confirm();
    setFailed(false);
    setChecking(true);
    try {
      if (action === "check") setTailnet(await host.tailscale());
      else {
        await host.openTailscale(action);
        if (action === "download") setDownloadStarted(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  };

  const existing = status.installed === "app";
  const actions = {
    download: "desktop.reach.download",
    app: "desktop.here.openTailscale",
    check: "desktop.first.run.checkAgain",
    confirm: settled
      ? "desktop.first.run.enable"
      : existing
        ? "desktop.first.run.startShared"
        : "desktop.first.run.installShared",
  };
  const local = settled
    ? status.reach
      ? "desktop.first.run.open"
      : "desktop.first.run.continueLocal"
    : existing
      ? "desktop.first.run.startLocal"
      : "desktop.first.run.installOnly";
  return (
    <Flow
      screen="net"
      step={t("desktop.first.run.flow")}
      title={t("desktop.first.run.netTitle")}
      titleRef={title}
      lead={t("desktop.first.run.netLead")}
      onBack={settled ? undefined : onBack}
      quiet={<Button onClick={onLocal}>{t(local)}</Button>}
      action={
        <Button variant="primary" icon={icons[action]} loading={checking} onClick={() => void next()}>
          {t(actions[action])}
        </Button>
      }
    >
      <ReachWayPicker
        value={way}
        onChange={(next) => {
          onChange(next);
          setInvalid(false);
          setFailed(false);
        }}
        platform={host.platform}
        tailnet={tailnet}
        port={status.port}
        onTailnet={setTailnet}
        installation={{ downloadStarted, address }}
        problem={invalid ? { why: "notHttps" } : null}
        onSubmit={confirm}
      />
      {failed && tailnet && action !== "confirm" && (
        <p className="dk-first__problem dk-honest" role="alert">
          {t("desktop.first.run.tailscaleFailed")}
        </p>
      )}
    </Flow>
  );
}
