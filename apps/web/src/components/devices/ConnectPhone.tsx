import {
  type ComputerDevice,
  type PhoneDevice,
  useIphoneDevMode,
  useLookForPhones,
  useWifiIphones,
  useXcodeFix,
  type XcodeFix,
} from "@agenteschat/client";
import {
  ANDROID_SLOW_MS,
  ANDROID_TICKABLE,
  ANDROID_UDEV,
  ANDROID_USB_DRIVERS,
  type AndroidStage,
  type AndroidStep,
  androidNotShowing,
  androidStage,
  androidSteps,
  computerLine,
  DDIS_UPDATE,
  failedOnLocalNetwork,
  IPHONE_STEPS,
  type IphoneStep,
  iosMajor,
  iphoneNoTeam,
  iphoneOf,
  iphoneOverWifi,
  iphoneSteps,
  isIphoneWifiReason,
  PHONE_APP_IN_STORE,
  phoneLine,
  RUNNER_UPDATE_COMMAND,
  reasonText,
  tooOldVersion,
  useIphoneRestart,
  useStalled,
  wifiHosts,
  wifiPairLive,
  wifiPairText,
  XCODE_FIX_COMMAND,
  type XcodeFixStage,
  xcodeBlockedOf,
  xcodeFixStage,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { computerKind, computerShape } from "@agenteschat/client/lib/machines";
import { DOWNLOAD_URL } from "@agenteschat/i18n/docs";
import {
  Button,
  Card,
  CardHeader,
  ComputerIcon,
  DialogBody,
  Disclosure,
  Field,
  Icon,
  InfoHint,
  Input,
  Locked,
  PixelSpinner,
  QrCode,
  Segmented,
  Select,
  SettingsPath,
  useNow,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useIsThisMac } from "@/components/ThisMac";
import { desktopHasSettingsLayer, thisMac } from "@/lib/desktop";
import { publicOrigin } from "@/lib/public-origin";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { FlowFooter, type FlowProps } from "./flow";
import { DevicePortrait } from "./parts";
import { useDevices, useUpdatePhone, useWifiPairing } from "./queries";
import { ShareSwitch } from "./ShareSwitch";
import { Step } from "./Step";

/**
 * The iPhones on a Mac's Wi-Fi that already trust it, offered to who may manage the Mac: "Also on this Mac's Wi-Fi:
 * Sam's iPhone", and Use over Wi-Fi. Nothing shows for anyone else, for another computer or while the Mac is offline.
 * `card`: on the Mac's page with no phone yet, in a card of its own.
 */
export function WifiIphoneOffer({ host, card = false }: { host: ComputerDevice; card?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const on = host.mayManage && computerKind(host.os) === "mac" && host.status.kind !== "offline";
  const { available, pick } = useWifiIphones(org.id, host.id, on);
  if (available.length === 0) return null;
  const list = (
    <ul className="dv-wifi" aria-label={t("devices.iphone.wifi.list", { mac: host.name })}>
      {available.map((p) => (
        <li key={p.serial} className="dv-wifi__row">
          <span className="dv-wifi__name ac-iconline small">
            <Icon name="phone" size={14} />
            <span className="ac-hintline">
              <span>{t("devices.iphone.wifi.also", { name: p.name ?? p.model })}</span>
              <InfoHint name={t("common.about", { label: t("devices.iphone.wifi.use") })}>
                {t("devices.iphone.wifi.hint")}
              </InfoHint>
            </span>
          </span>
          <Button
            size="sm"
            loading={pick.isPending && pick.variables === p.serial}
            disabled={pick.isPending}
            onClick={() => pick.mutate(p.serial, { onError: (err) => toast.show(errorText(t, err), "error") })}
          >
            {t("devices.iphone.wifi.use")}
          </Button>
        </li>
      ))}
    </ul>
  );
  return card ? (
    <Card aria-labelledby="dv-pc-wifi">
      <CardHeader id="dv-pc-wifi" title={t("devices.phonesHere")} />
      {list}
    </Card>
  ) : (
    list
  );
}

/** While a phone flow is open, the list is asked every 2 s too: the phone may show up between events. */
const PHONE_POLL_MS = 2000;

/** A tiny drawing of the phone's own setting row, the row to find ringed: a tap count or its switch. */
function SettingRowDrawing({ title, sub, taps }: { title: string; sub: string; taps?: number }) {
  return (
    <div className="dv-setting" role="img" aria-label={title}>
      <span className="dv-setting__text">
        <b>{title}</b>
        <small>{sub}</small>
      </span>
      {taps ? (
        <span className="dv-setting__tap">
          <Icon name="pointer" size={14} />
          {taps}×
        </span>
      ) : (
        <span className="dv-setting__switch" data-on="" />
      )}
    </div>
  );
}

/**
 * Android's own "Allow USB debugging?" prompt, drawn in the app's language with Android's own words for it (we can
 * only draw it: nothing may tick it or tap Allow for the person).
 */
export function UsbPrompt({ wifi = false }: { wifi?: boolean }) {
  const { t } = useTranslation();
  const title = t(wifi ? "devices.android.prompt.titleWifi" : "devices.android.prompt.title");
  return (
    <div className="dv-setting dv-setting--dialog" role="img" aria-label={title}>
      <span className="dv-setting__title">{title}</span>
      <span className="dv-setting__row">
        {/* The checkbox's look, drawn: nothing here can be ticked. */}
        <span className="ac-check" data-state="checked" aria-hidden="true">
          <span className="ac-check__mark" data-state="checked">
            <svg viewBox="0 0 12 12" fill="none" className="ac-check__svg" aria-hidden="true">
              <path className="ac-check__tick" d="m2.5 6.2 2.3 2.3 4.7-5" />
            </svg>
          </span>
        </span>
        {t(wifi ? "devices.android.prompt.alwaysWifi" : "devices.android.prompt.always")}
      </span>
      <span className="dv-setting__btns">
        <span>{t("devices.android.prompt.cancel")}</span>
        <span className="dv-setting__tap">
          <Icon name="pointer" size={14} />
          {t("devices.android.prompt.allow")}
        </span>
      </span>
    </div>
  );
}

/** The phone makers' USB drivers for Windows, on their official pages. */
function DriverLinks() {
  const { t } = useTranslation();
  const links = [
    [ANDROID_USB_DRIVERS.google, t("devices.android.drivers.google")],
    [ANDROID_USB_DRIVERS.samsung, t("devices.android.drivers.samsung")],
    [ANDROID_USB_DRIVERS.others, t("devices.android.drivers.others")],
  ] as const;
  return (
    <span className="dv-links">
      {links.map(([href, label]) => (
        <a key={href} className="ac-link" href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ))}
    </span>
  );
}

/**
 * By cable. Developer options and USB debugging happen on the phone, where the computer can't see them until the
 * phone shows up: the person ticks them (Done), and may untick their own tick. One step is open at a time, a done one
 * opens again from its title. Once the computer sees the phone in any state, every step before Allow is done. After
 * 30 s on the cable step with no phone, why one may not show up, for the computer's system.
 */
function CableSteps({ host, stage }: { host: ComputerDevice; stage: AndroidStage }) {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState<ReadonlySet<AndroidStep>>(() => new Set());
  // A step opened from its title stays open until the computer moves on.
  const [asked, setAsked] = useState<{ step: AndroidStep; at: AndroidStage["kind"] } | null>(null);
  const steps = androidSteps(stage, ticked, asked?.at === stage.kind ? asked.step : null);
  const waiting = stage.kind === "looking" && steps.now === "plug";
  const [since, setSince] = useState<number | null>(null);
  if (waiting !== (since !== null)) setSince(waiting ? Date.now() : null);
  const now = useNow(waiting ? 1000 : false);
  const slow = since !== null && Math.max(now, Date.now()) - since >= ANDROID_SLOW_MS;
  const linux = computerKind(host.os) === "linux";
  const tick = (step: AndroidStep, on: boolean) => {
    setTicked((had) => {
      const next = new Set(had);
      if (on) next.add(step);
      else next.delete(step);
      return next;
    });
    setAsked(null);
  };
  const fold = (step: AndroidStep) => ({
    state: steps.states[step],
    open: steps.open === step,
    onOpen: () => setAsked({ step, at: stage.kind }),
    live: !ANDROID_TICKABLE.has(step),
  });
  /** Done, or Not done yet on a tick only the person gave. */
  const mark = (step: AndroidStep) =>
    steps.states[step] !== "done" ? (
      <Button size="sm" icon="check" onClick={() => tick(step, true)}>
        {t("devices.android.done")}
      </Button>
    ) : steps.byHand.has(step) ? (
      <button type="button" className="ac-link ac-link--muted small" onClick={() => tick(step, false)}>
        {t("devices.android.notYet")}
      </button>
    ) : null;
  const plugText =
    stage.kind === "driver"
      ? t(linux ? "devices.android.noDriverLinux" : "devices.android.noDriver", { computer: host.name })
      : steps.states.plug === "done"
        ? t("devices.android.plugged", { computer: host.name })
        : t("devices.android.looking", { computer: host.name });
  return (
    <ol className="dv-steps">
      <Step {...fold("devOptions")} title={t("devices.android.devOptions")} text={t("devices.android.devOptionsText")}>
        <SettingRowDrawing
          title={t("devices.android.buildNumber")}
          sub={t("devices.android.buildNumberSub")}
          taps={7}
        />
        {mark("devOptions")}
      </Step>
      <Step
        {...fold("usbDebugging")}
        title={t("devices.android.usbDebugging")}
        text={t("devices.android.usbDebuggingText")}
      >
        <SettingRowDrawing title={t("devices.android.usbRow")} sub={t("devices.android.usbRowSub")} />
        {mark("usbDebugging")}
      </Step>
      <Step {...fold("plug")} title={t("devices.android.plug")} text={plugText}>
        {stage.kind === "driver" ? (
          linux ? (
            <a className="ac-link small" href={ANDROID_UDEV} target="_blank" rel="noopener noreferrer">
              {t("devices.android.udev")}
            </a>
          ) : (
            <DriverLinks />
          )
        ) : slow && waiting ? (
          <section className="dv-slow" aria-labelledby="dv-slow-title">
            <p className="dv-slow__title" id="dv-slow-title">
              {t("devices.android.slow")}
            </p>
            {/* biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics under list-style: none */}
            <ul className="dv-slow__list" role="list">
              {androidNotShowing(host.os).map((item) => (
                <li key={item}>
                  {t(`devices.android.help.${item}`)}
                  {item === "usbDebugging" && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="ac-link"
                        onClick={() => setAsked({ step: "usbDebugging", at: stage.kind })}
                      >
                        {t("devices.android.help.seeStep")}
                      </button>
                    </>
                  )}
                  {item === "driver" && <DriverLinks />}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </Step>
      <Step {...fold("allow")} title={t("devices.android.allow")} text={t("devices.android.allowText")}>
        <UsbPrompt />
      </Step>
    </ol>
  );
}

type WifiPair = ReturnType<typeof useWifiPairing>;

/**
 * Over Wi-Fi: Developer options, Wireless debugging (with Android's "on this network" prompt drawn), then the QR the
 * computer shows beside the steps, or the six-digit code typed here. The last step's line follows the computer:
 * waiting for the scan, found and pairing, connecting, or why it failed with Try again.
 */
function WifiSteps({ pair, host, mac }: { pair: WifiPair; host: ComputerDevice; mac: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const computer = host.name;
  // In the app on that very Mac, the Local Network permission is asked here, just in time (ADR 0265 §7): as the first
  // pairing starts (once: after that the app opens System Settings, which a pairing shouldn't do by itself), and again
  // from the failure it causes.
  const here = useIsThisMac(org.id, host.id);
  useEffect(() => {
    if (!mac || !here || !desktopHasSettingsLayer() || storage.get(STORAGE_KEYS.localNetworkAsked) === "1") return;
    storage.set(STORAGE_KEYS.localNetworkAsked, "1");
    void thisMac.localNetwork().catch(() => {});
  }, [mac, here]);
  const p = pair.pairing;
  const localNetwork = mac && here && failedOnLocalNetwork(p);
  const found = p !== undefined && (p.state === "pairing" || p.state === "connecting" || p.state === "connected");
  const failed = Boolean(pair.error) || p?.state === "failed";
  const line = pair.error
    ? errorText(t, pair.error)
    : p
      ? wifiPairText(t, p, computer, mac)
      : pair.way === "qr"
        ? t("devices.wifiPair.making")
        : undefined;
  const code = pair.way === "code";
  return (
    <ol className="dv-steps">
      {/* Done, a step's how-to goes, as a USB setup's folded steps do: its title says what was done. */}
      <Step
        state={found ? "done" : "waiting"}
        title={t("devices.android.devOptions")}
        text={found ? undefined : t("devices.android.devOptionsText")}
      >
        <SettingRowDrawing
          title={t("devices.android.buildNumber")}
          sub={t("devices.android.buildNumberSub")}
          taps={7}
        />
      </Step>
      <Step
        state={found ? "done" : "waiting"}
        title={t("devices.wifiPair.wireless")}
        text={found ? undefined : t("devices.wifiPair.wirelessText")}
      >
        <UsbPrompt wifi />
      </Step>
      <Step
        state={failed ? "needs" : p && !wifiPairLive(p) ? "done" : "current"}
        title={t(code ? "devices.wifiPair.code" : "devices.wifiPair.scan")}
        text={line}
      >
        <SettingsPath
          label={t("devices.onThePhone")}
          segments={[
            t("devices.android.path.devOptions"),
            t("devices.android.path.wireless"),
            t(code ? "devices.android.path.pairCode" : "devices.wifiPair.pathQr"),
          ]}
        />
        {code ? (
          <CodeForm pair={pair} locked={pair.starting || wifiPairLive(p)} />
        ) : (
          <p className="dv-step__text dv-narrow">{t("devices.wifiPair.narrow")}</p>
        )}
        {failed && (!code || localNetwork) && (
          <span className="dv-step__acts">
            {localNetwork && (
              <Button size="sm" onClick={() => void thisMac.localNetwork().catch(() => {})}>
                {t("devices.wifiPair.openLocalNetwork")}
              </Button>
            )}
            {!code && (
              <Button size="sm" onClick={pair.retry}>
                {t("devices.wifiPair.tryAgain")}
              </Button>
            )}
          </span>
        )}
        <button type="button" className="ac-link small" onClick={() => pair.switchWay(code ? "qr" : "code")}>
          {t(code ? "devices.wifiPair.useQr" : "devices.wifiPair.useCode")}
        </button>
      </Step>
    </ol>
  );
}

/** The six digits and the address Pair device with pairing code shows, typed here; kept after a failure. */
function CodeForm({ pair, locked }: { pair: WifiPair; locked: boolean }) {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const ready = /^\S+:\d{1,5}$/.test(address.trim()) && /^\d{6}$/.test(code);
  return (
    <Locked when={locked}>
      <form
        className="ac-form dv-pair-code"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !locked) pair.pairWithCode({ address: address.trim(), code });
        }}
      >
        <Field label={t("devices.wifiPair.address")} id="dv-pair-address">
          <Input
            value={address}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder={t("devices.wifiPair.addressExample")}
            maxLength={80}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field label={t("devices.wifiPair.pairingCode")} id="dv-pair-code">
          <Input
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            maxLength={6}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={!ready || locked} loading={locked}>
          {t("devices.wifiPair.pair")}
        </Button>
      </form>
    </Locked>
  );
}

/** Android's own pairing QR beside the steps, faded once the phone took it or the pairing ended. */
function WifiCard({ pair }: { pair: WifiPair }) {
  const { t } = useTranslation();
  const p = pair.pairing;
  const qr = p?.qr;
  return (
    <div className={(p && p.state !== "waiting") || pair.error ? "dv-qr dv-qr--used" : "dv-qr"}>
      <span className="dv-qr__code">
        {qr ? (
          <QrCode text={qr} label={t("devices.wifiPair.qrLabel")} />
        ) : (
          <span className="dv-qr__wait">
            {pair.error ? <Icon name="alert" size={20} /> : <PixelSpinner size={24} />}
          </span>
        )}
      </span>
      <span className="dv-qr__text">
        <p className="dv-qr__line">{t("devices.wifiPair.qrLine")}</p>
        <p className="dv-qr__caption">{t("devices.wifiPair.qrCaption")}</p>
      </span>
    </div>
  );
}

/** A computer to plug into: its line icon, name and whether it's online, online ones first. */
function HostSelect({
  hosts,
  value,
  onChange,
  id,
}: {
  hosts: ComputerDevice[];
  value: string;
  onChange: (id: string) => void;
  id: string;
}) {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      value={value}
      onValueChange={onChange}
      options={hosts.map((h) => ({
        value: h.id,
        label: t(h.status.kind === "offline" ? "devices.host.offline" : "devices.host.online", { name: h.name }),
        leading: <ComputerIcon kind={computerShape(h)} size={16} />,
        description: computerLine(t, h),
      }))}
    />
  );
}

const onlineFirst = (a: ComputerDevice, b: ComputerDevice) =>
  Number(a.status.kind === "offline") - Number(b.status.kind === "offline");

/** The computer a phone flow starts on: the one asked for, else the viewer's own online one, else any online one. */
function pickHost(hosts: ComputerDevice[], wanted: string | null, me: string) {
  return (
    hosts.find((h) => h.id === wanted) ??
    hosts.find((h) => h.ownerUserId === me && h.status.kind !== "offline") ??
    hosts.find((h) => h.status.kind !== "offline") ??
    hosts[0]
  );
}

/** No computer to plug a phone into yet: say so, and offer to connect one. */
function NeedsComputer({ text, onConnect }: { text: string; onConnect: () => void }) {
  const { t } = useTranslation();
  return (
    <p className="setup-progress setup-progress--line ac-iconline" role="status">
      <Icon name="info" size={14} />
      <span>
        {text}{" "}
        <button type="button" className="ac-link" onClick={onConnect}>
          {t("devices.connectComputer")}
        </button>
      </span>
    </p>
  );
}

/**
 * An Android phone through a computer people connected: pick the computer, then a checklist the computer drives (it
 * sees the phone ask to allow USB debugging, then ready). Once our phone app is in the store, a QR beside it opens the
 * same steps there, where buttons open each setting. Over Wi-Fi: the computer shows Android's pairing QR (or takes the
 * six-digit code), then finds, pairs and connects the phone by itself.
 */
export function AndroidFlow({
  onClose,
  onBack,
  setTitle,
  hostId,
  onConnectComputer,
}: FlowProps & { hostId: string | null; onConnectComputer: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const devices = useDevices(org.id, PHONE_POLL_MS);
  const all = (devices.data?.devices ?? []).filter((d) => d.machineKind !== "managed").sort(onlineFirst);
  const [picked, setPicked] = useState<string | null>(hostId);
  const [way, setWay] = useState<"cable" | "wifi">("cable");
  // Pairing puts the phone on the computer's own adb: only computers the person may manage.
  const hosts = way === "wifi" ? wifiHosts(all) : all;
  const host = pickHost(hosts, picked, me.user.id);
  const wifi = useWifiPairing(org.id, host?.id ?? null, way === "wifi" && host?.status.kind !== "offline");
  const pairedId = wifi.pairing?.phoneId;
  const paired = pairedId ? host?.phones.find((p) => p.id === pairedId) : undefined;
  // The phones each computer had when the dialog opened: only a new one (or one still asking) is the one being plugged.
  const known = useRef<Set<string> | null>(null);
  if (!known.current && devices.data)
    known.current = new Set(devices.data.devices.flatMap((d) => d.phones.map((p) => p.id)));
  const stage = androidStage(host, known.current ?? new Set());
  useLookForPhones(
    org.id,
    host?.id ?? null,
    way === "cable" && host?.status.kind !== "offline" && stage.kind !== "ready",
  );
  const readyName = paired?.name ?? (stage.kind === "ready" ? stage.phone.name : null);
  useEffect(
    () => setTitle(readyName ? t("devices.android.connectedTitle", { name: readyName }) : t("devices.android.title")),
    [readyName, setTitle, t],
  );
  if (paired && host) return <PhoneConnected phone={paired} host={host} onClose={onClose} />;
  if (stage.kind === "ready" && host) return <PhoneConnected phone={stage.phone} host={host} onClose={onClose} />;
  // The address the phone opens: this server's public one, never the loopback address of the computer that runs it
  // (ADR 0265 §5).
  const origin = typeof window === "undefined" ? "" : publicOrigin();
  const guide =
    host && PHONE_APP_IN_STORE.android
      ? `${origin}/org/${org.id}/settings/devices/android-setup?computer=${encodeURIComponent(host.id)}`
      : "";
  const steps =
    way === "cable"
      ? host && <CableSteps key={host.id} host={host} stage={stage} />
      : host && <WifiSteps pair={wifi} host={host} mac={computerKind(host.os) === "mac"} />;
  return (
    <>
      <DialogBody className="dv-android">
        {!devices.data ? (
          devices.isError ? (
            <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />
          ) : (
            <LoadingLine width={240} />
          )
        ) : hosts.length === 0 && way === "cable" ? (
          <NeedsComputer text={t("devices.android.noComputer")} onConnect={onConnectComputer} />
        ) : (
          // The computer and the way span the body on every tab, so switching ways never moves them; a QR sits
          // beside the steps alone.
          <div className="stack-4" style={{ gap: "var(--space-4)" }}>
            {host && (
              <Field
                label={t(way === "cable" ? "devices.android.plugInto" : "devices.android.pairWith")}
                id="dv-android-host"
              >
                <HostSelect hosts={hosts} value={host.id} onChange={setPicked} id="dv-android-host" />
              </Field>
            )}
            <Segmented
              block
              label={t("devices.android.way")}
              value={way}
              onValueChange={setWay}
              options={[
                {
                  value: "cable",
                  label: (
                    <>
                      {t("devices.android.cable")}
                      <span className="dv-seg__note">{t("devices.android.recommended")}</span>
                    </>
                  ),
                },
                { value: "wifi", label: t("devices.android.wifi") },
              ]}
            />
            {!host ? (
              <NeedsComputer text={t("devices.wifiPair.noComputer")} onConnect={onConnectComputer} />
            ) : host.status.kind === "offline" ? (
              <p className="setup-progress setup-progress--line ac-iconline" role="status">
                <Icon name="dash" size={14} />
                <span>{t("devices.android.hostOffline", { computer: host.name })}</span>
              </p>
            ) : (
              <div className="dv-split">
                {steps}
                {way === "wifi" && wifi.way === "qr" ? (
                  <WifiCard pair={wifi} />
                ) : guide ? (
                  <div className="dv-qr">
                    <span className="dv-qr__code">
                      <QrCode text={guide} label={t("devices.android.qrLabel")} />
                    </span>
                    <span className="dv-qr__text">
                      <p className="dv-qr__line">{t("devices.android.qrLine")}</p>
                      <p className="dv-qr__caption">{t("devices.android.qrCaption")}</p>
                    </span>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        )}
      </DialogBody>
      <FlowFooter
        onClose={onClose}
        onBack={onBack}
        note={
          way === "wifi" ? (
            <span className="ac-iconline small muted">
              <Icon name="info" size={14} />
              <span>{t("devices.android.wifiNote")}</span>
            </span>
          ) : undefined
        }
      />
    </>
  );
}

/**
 * The phone showed up ready: its portrait and facts, whether the whole workspace may use it (saved at once), and its
 * name, saved on Done.
 */
function PhoneConnected({ phone, host, onClose }: { phone: PhoneDevice; host: ComputerDevice; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const update = useUpdatePhone(org.id);
  const [name, setName] = useState(phone.name);
  // Read from the list, which the switch's save patches at once; an iPhone follows its Mac's rule (null): no switch.
  const audience = useDevices(org.id)
    .data?.devices.flatMap((d) => d.phones)
    .find((p) => p.id === phone.id)?.audience;
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const done = () => {
    const clean = name.trim();
    if (!clean || clean === phone.name) return onClose();
    update.mutate({ id: phone.id, name: clean }, { onSuccess: onClose, onError: failed });
  };
  return (
    <>
      <Locked when={update.isPending}>
        <DialogBody>
          <div className="ac-faceline" role="status">
            <DevicePortrait device={phone} />
            <span className="dv-connected__text">
              <span className="dv-connected__name ac-captop">{phone.name}</span>
              <span className="dv-connected__facts">{phoneLine(t, phone, host.name)}</span>
            </span>
          </div>
          <Field label={t("devices.name")} id="dv-phone-name" example={t("devices.nameHelp")}>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          {audience && phone.mayManage && (
            <ShareSwitch
              id="dv-phone-share"
              audience={audience}
              saving={update.isPending}
              hint={t("devices.who.phoneHint", { host: host.name })}
              onChange={(next) => update.mutate({ id: phone.id, audience: next }, { onError: failed })}
            />
          )}
        </DialogBody>
      </Locked>
      <FlowFooter onClose={onClose}>
        <Button variant="primary" onClick={done} loading={update.isPending} disabled={update.isPending}>
          {t("devices.done")}
        </Button>
      </FlowFooter>
    </>
  );
}

const APP_STORE_XCODE = "https://apps.apple.com/app/xcode/id497799835";

const FIX_PHASES = ["select", "license", "firstLaunch"] as const;

/**
 * The Xcode step's fix by the Mac itself (`select`): the button first and the Terminal way second, the password window
 * open on the Mac, the three commands ticking, and a way back after a miss or a failure.
 */
function XcodeFixActs({
  stage,
  fix,
  canFix,
  busy,
  onFix,
  onCancel,
  onTerminal,
}: {
  stage: XcodeFixStage;
  fix: XcodeFix | null | undefined;
  canFix: boolean;
  busy: boolean;
  onFix: () => void;
  onCancel: () => void;
  onTerminal: () => void;
}) {
  const { t } = useTranslation();
  const fixButton = (label: string, variant: "primary" | "default" = "primary") => (
    <Button size="sm" variant={variant} loading={busy} disabled={busy} onClick={onFix}>
      {label}
    </Button>
  );
  if (stage === "terminal")
    return (
      <>
        <CommandBlock command={XCODE_FIX_COMMAND} />
        <span className="ac-iconline small muted">
          <Icon name="info" size={14} />
          <span>{t("devices.iphone.xcodeFix.follows")}</span>
        </span>
        {canFix && <span className="dv-step__acts">{fixButton(t("devices.iphone.xcodeFix.fix"), "default")}</span>}
      </>
    );
  if (stage === "still")
    return (
      <>
        <CommandBlock command={XCODE_FIX_COMMAND} />
        {canFix && <span className="dv-step__acts">{fixButton(t("common.retry"))}</span>}
      </>
    );
  if (stage === "asking")
    return (
      <>
        {/* What macOS shows on the Mac, so the password window isn't a surprise there. */}
        <div className="dv-mac-ask" aria-hidden="true">
          <span className="dv-mac-ask__lock">
            <Icon name="lock" size={16} />
          </span>
          <b>{t("devices.iphone.xcodeFix.window")}</b>
          <span className="dv-mac-ask__field">{t("auth.password")}</span>
          <span className="dv-mac-ask__buttons">
            <span>{t("common.cancel")}</span>
            <span data-default="">{t("devices.iphone.xcodeFix.ok")}</span>
          </span>
        </div>
        <span className="dv-step__acts">
          <Button size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        </span>
      </>
    );
  if (stage === "running" || stage === "done") {
    const step = stage === "done" ? FIX_PHASES.length : (fix?.step ?? 0);
    return (
      <ul className="dv-fix-phases">
        {FIX_PHASES.map((phase, i) => (
          <li key={phase} className="ac-iconline small" data-done={i < step ? "" : undefined}>
            {i < step ? (
              <Icon name="check" size={14} />
            ) : i === step ? (
              <PixelSpinner size={14} />
            ) : (
              <Icon name="dash" size={14} />
            )}
            <span>{t(`devices.iphone.xcodeFix.phases.${phase}`)}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <span className="dv-step__acts">
      {fixButton(t(stage === "offer" ? "devices.iphone.xcodeFix.fix" : "common.retry"))}
      <Button size="sm" variant="link" onClick={onTerminal}>
        {t("devices.iphone.xcodeFix.terminal")}
      </Button>
    </span>
  );
}

/**
 * Under Developer Mode: "check again" (the Mac reads the iPhone now), and why the switch may be missing, each with its
 * one way out: hidden until Xcode asks (Xcode opened on the Mac by who manages it), never unlocked after the restart
 * (check again), or a Mac whose app can't do either (update it). Open once the step sits unchanged (`open`), or asked.
 */
function DevModeHelp({ mac, open }: { mac: ComputerDevice; open: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { look, openXcode } = useIphoneDevMode(org.id, mac.id);
  const [asked, setAsked] = useState(false);
  const outdated = mac.opensXcode === false;
  const mayOpen = mac.mayManage && !outdated && openXcode.data?.opened !== false;
  return (
    <>
      <span className="dv-step__acts">
        <Button
          size="sm"
          icon="refresh"
          loading={look.isPending}
          disabled={look.isPending}
          onClick={() => look.mutate(undefined, { onError: (err) => toast.show(errorText(t, err), "error") })}
        >
          {t("devices.iphone.devModeCheck")}
        </Button>
      </span>
      {look.isSuccess && (
        <span className="ac-iconline small" role="status">
          <Icon name="info" size={14} />
          <span>{t("devices.iphone.devModeStillOff")}</span>
        </span>
      )}
      {open || asked ? (
        <section className="dv-slow" aria-labelledby="dv-devmode-title">
          <p className="dv-slow__title" id="dv-devmode-title">
            {t("devices.iphone.devModeMissing.title")}
          </p>
          {/* biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics under list-style: none */}
          <ul className="dv-slow__list" role="list">
            <li>
              <span className="ac-actline">
                <span>
                  {openXcode.data?.opened
                    ? t("devices.iphone.devModeMissing.opened", { mac: mac.name })
                    : mayOpen
                      ? t("devices.iphone.devModeMissing.hidden")
                      : t("devices.iphone.devModeMissing.hiddenOpen", { mac: mac.name })}
                </span>
                {mayOpen && !openXcode.data?.opened && (
                  <Button
                    size="sm"
                    loading={openXcode.isPending}
                    disabled={openXcode.isPending}
                    onClick={() =>
                      openXcode.mutate(undefined, { onError: (err) => toast.show(errorText(t, err), "error") })
                    }
                  >
                    {t("devices.iphone.devModeMissing.openXcode")}
                  </Button>
                )}
              </span>
            </li>
            <li>{t("devices.iphone.devModeMissing.unlock")}</li>
            {outdated && (
              <li>
                <span className="ac-actline">
                  <span>{t("devices.iphone.devModeMissing.outdated", { mac: mac.name })}</span>
                  <Button asChild size="sm" icon="external">
                    <a href={DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                      {t("hosting.get.download")}
                    </a>
                  </Button>
                </span>
                <CommandBlock command={RUNNER_UPDATE_COMMAND} />
              </li>
            )}
          </ul>
        </section>
      ) : (
        <button type="button" className="ac-link small" aria-expanded="false" onClick={() => setAsked(true)}>
          {t("devices.iphone.devModeMissing.title")}
        </button>
      )}
    </>
  );
}

/**
 * An iPhone through a Mac: pick the Mac, then the checklist mirrored from what the Mac reports. Steps on the iPhone
 * show their Settings path: no app or page can open those screens.
 */
export function IphoneFlow({
  onClose,
  onBack,
  setTitle,
  hostId,
  onConnectComputer,
}: FlowProps & { hostId: string | null; onConnectComputer: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const devices = useDevices(org.id, PHONE_POLL_MS);
  // Its first steps read the Mac's Xcode and Apple Account, which the server tells only who may manage that Mac.
  const macs = (devices.data?.devices ?? [])
    .filter((d) => d.mayManage && computerKind(d.os) === "mac")
    .sort(onlineFirst);
  const [picked, setPicked] = useState<string | null>(hostId);
  const mac = pickHost(macs, picked, me.user.id);
  const phone = iphoneOf(mac);
  const reason = phone && "reason" in phone.status ? phone.status.reason : null;
  const restart = useIphoneRestart(phone ? { key: phone.id, reason } : null);
  const states = iphoneSteps(mac, phone, restart === "restarting");
  const ready = IPHONE_STEPS.every((s) => states[s] === "done");
  const tooOld = phone?.status.kind === "unsupported";
  const blocked = xcodeBlockedOf(mac);
  const at = IPHONE_STEPS.find((s) => states[s] === "current" || states[s] === "needs") ?? null;
  const toast = useToast();
  // The Mac fixes its own Xcode: in use and licensed (`select`), or the support files for a newer iOS (`update`).
  const fixKind = blocked ? "select" : reason === "xcode_too_old" && phone?.osVersion ? "update" : null;
  const mayFix = !!mac && mac.status.kind !== "offline";
  const xfix = useXcodeFix(org.id, mac?.id ?? null, at === "xcode" && !!fixKind && mayFix);
  const [terminal, setTerminal] = useState(false);
  const fix = xfix.view?.fix;
  const stage = fixKind ? xcodeFixStage(fix, fixKind, { mayFix, terminal, outdated: !!xfix.view?.update }) : null;
  const startFix = () => {
    if (!fixKind) return;
    setTerminal(false);
    xfix.start.mutate(fixKind, { onError: (err) => toast.show(errorText(t, err), "error") });
  };
  const cancelFix = () => xfix.cancel.mutate(undefined, { onError: (err) => toast.show(errorText(t, err), "error") });
  // The Mac reports by itself; a step that sits unchanged gets what most likely holds it. Nothing to add for an iPhone
  // below iOS 17, nor where the step's own text already says what to do (a helper the person must act on, no team,
  // Xcode installed but blocked), nor over Wi-Fi: those lines are about the cable.
  const stalled = useStalled(
    at &&
      mac &&
      !tooOld &&
      !(phone && iphoneOverWifi(phone)) &&
      !(at === "helper" && states.helper === "needs") &&
      !(at === "account" && iphoneNoTeam(mac, phone)) &&
      !(at === "xcode" && blocked)
      ? [mac.id, at, phone?.id, reason].join(":")
      : null,
  );
  const [plugged, setPlugged] = useState(false);
  const looking = at === "connected" && !phone;
  useEffect(() => setTitle(t("devices.iphone.title")), [setTitle, t]);
  const macName = mac?.name ?? "";
  const sdk = mac?.toolchains.xcodeSdk;
  /** The line a fix under way, done, missed or failed says. */
  const fixLine = (at: XcodeFixStage) =>
    at === "asking"
      ? t("devices.iphone.xcodeFix.asking", { mac: macName })
      : at === "running"
        ? t(fixKind === "update" ? "devices.iphone.xcodeFix.updating" : "devices.iphone.xcodeFix.running", {
            mac: macName,
          })
        : at === "done"
          ? t("devices.iphone.xcodeFix.done", { mac: macName })
          : at === "missed"
            ? t("devices.iphone.xcodeFix.missed", { mac: macName })
            : at === "still"
              ? t(
                  fix?.still === "license"
                    ? "devices.iphone.xcodeFix.stillLicense"
                    : "devices.iphone.xcodeFix.stillCommandLineTools",
                  { mac: macName },
                )
              : fix?.message
                ? t("devices.iphone.xcodeFix.failed", { mac: macName, message: fix.message })
                : t("devices.iphone.xcodeFix.failedAny", { mac: macName });
  const text: Record<IphoneStep, ReactNode> = {
    xcode:
      states.xcode === "done"
        ? t("devices.iphone.xcodeDone", { version: mac?.toolchains.xcode ?? "" })
        : reason === "xcode_too_old"
          ? phone?.osVersion
            ? t(sdk ? "devices.iphone.xcodeOld" : "devices.iphone.xcodeOldAny", {
                name: phone.name,
                version: phone.osVersion,
                major: iosMajor(phone.osVersion),
                sdk,
                mac: macName,
              })
            : reasonText(t, reason)
          : blocked
            ? stage === "terminal"
              ? t(
                  xfix.view?.update
                    ? "devices.iphone.xcodeFix.outdated"
                    : blocked === "license"
                      ? "devices.iphone.xcodeLicense"
                      : "devices.iphone.xcodeCommandLineTools",
                  { mac: macName },
                )
              : !stage || stage === "offer"
                ? t(
                    blocked === "license"
                      ? "devices.iphone.xcodeFix.license"
                      : "devices.iphone.xcodeFix.commandLineTools",
                    { mac: macName },
                  )
                : fixLine(stage)
            : t("devices.iphone.xcodeText", { mac: macName }),
    tools: states.tools === "done" ? t("devices.iphone.toolsDone") : t("devices.iphone.toolsText"),
    account:
      states.account === "done"
        ? (mac?.toolchains.appleTeam ?? t("devices.iphone.accountDone"))
        : iphoneNoTeam(mac, phone)
          ? t("devices.iphone.teamMissingText")
          : t("devices.iphone.accountText", { mac: macName }),
    connected:
      restart === "restarting"
        ? null
        : tooOld && phone
          ? t("devices.iphone.tooOld", { name: phone.name, version: tooOldVersion(t, phone.osVersion) })
          : phone && isIphoneWifiReason(reason) && reason !== "wifi_untrusted"
            ? t(`devices.iphone.wifiState.${reason}`, { name: phone.name })
            : states.connected === "done" && phone
              ? t("devices.iphone.connectedDone", { name: phone.name, version: phone.osVersion })
              : t("devices.iphone.connectedText", { mac: macName }),
    trust:
      states.trust === "done"
        ? t("devices.iphone.trustDone")
        : phone && reason === "wifi_untrusted"
          ? t("devices.iphone.wifiState.wifi_untrusted", { name: phone.name })
          : t("devices.iphone.trustText"),
    developerMode:
      states.developerMode === "done"
        ? t("devices.iphone.devModeDone")
        : restart === "restarting"
          ? t("devices.iphone.devModeRestarting")
          : restart === "back"
            ? t("devices.iphone.devModeBack")
            : t("devices.iphone.devModeText"),
    uiAutomation:
      reason === "ui_not_authorized" ? t("devices.iphone.uiRefusedText") : t("devices.iphone.uiAutomationText"),
    helper:
      reason === "ios_behind_xcode" && phone?.osVersion && sdk
        ? t("devices.iphone.iosBehind", { ios: phone.osVersion, sdk })
        : reason === "helper_untrusted"
          ? t("devices.iphone.helperUntrustedText")
          : reason === "team_limit"
            ? t("devices.iphone.teamLimitText")
            : t("devices.iphone.helperText"),
  };
  const more: Partial<Record<IphoneStep, ReactNode>> = {
    xcode:
      blocked && stage ? (
        <XcodeFixActs
          stage={stage}
          fix={fix}
          canFix={mayFix && !xfix.view?.update && fix?.state !== "unsupported"}
          busy={xfix.start.isPending}
          onFix={startFix}
          onCancel={cancelFix}
          onTerminal={() => setTerminal(true)}
        />
      ) : (
        <>
          <span className="dv-step__acts">
            <Button asChild size="sm" icon="external">
              <a href={APP_STORE_XCODE} target="_blank" rel="noopener noreferrer">
                {t("devices.iphone.getXcode")}
              </a>
            </Button>
            {fixKind === "update" && mayFix && !xfix.view?.update && stage !== "running" && (
              <Button size="sm" loading={xfix.start.isPending} disabled={xfix.start.isPending} onClick={startFix}>
                {t(stage === "offer" || stage === "terminal" ? "devices.iphone.xcodeFix.update" : "common.retry")}
              </Button>
            )}
          </span>
          {fixKind === "update" && stage && stage !== "offer" && stage !== "terminal" && (
            <span className="ac-iconline small" role="status">
              {stage === "running" ? <PixelSpinner size={14} /> : <Icon name="info" size={14} />}
              <span>{fixLine(stage)}</span>
            </span>
          )}
          {reason === "xcode_too_old" && phone?.osVersion && <CommandBlock command={DDIS_UPDATE} />}
        </>
      ),
    ...(looking && mac
      ? {
          connected: (
            <>
              {!plugged && !stalled && (
                <span className="dv-step__acts">
                  <Button size="sm" onClick={() => setPlugged(true)}>
                    {t("devices.iphone.pluggedIn")}
                  </Button>
                </span>
              )}
              <WifiIphoneOffer host={mac} />
            </>
          ),
        }
      : {}),
    developerMode:
      restart === "restarting" || !mac ? null : (
        <>
          {restart !== "back" && (
            <SettingsPath
              label={t("devices.onTheIphone")}
              segments={[
                t("devices.iphone.path.settings"),
                t("devices.iphone.path.privacy"),
                t("devices.iphone.path.devMode"),
              ]}
            />
          )}
          <DevModeHelp mac={mac} open={stalled} />
        </>
      ),
    uiAutomation: (
      <SettingsPath
        label={t("devices.onTheIphone")}
        segments={[
          t("devices.iphone.path.settings"),
          t("devices.iphone.path.developer"),
          t("devices.iphone.path.uiAutomation"),
        ]}
      />
    ),
    ...(reason === "helper_untrusted"
      ? {
          helper: (
            <SettingsPath
              label={t("devices.onTheIphone")}
              segments={[
                t("devices.iphone.path.settings"),
                t("devices.iphone.path.general"),
                t("devices.iphone.path.deviceManagement"),
              ]}
            />
          ),
        }
      : {}),
  };
  const note = (
    <span className="ac-iconline small muted">
      <Icon name="info" size={14} />
      <span>{t("devices.iphone.noMacNote")}</span>
    </span>
  );
  const step = (s: IphoneStep) => (
    <Step
      key={s}
      state={states[s]}
      title={s === "xcode" && blocked ? t("devices.iphone.xcodeBlockedTitle") : t(`devices.iphone.steps.${s}`)}
      text={text[s]}
    >
      {s === at && (more[s] || stalled || (looking && plugged)) ? (
        <>
          {more[s]}
          {(stalled || (looking && plugged)) && s !== "developerMode" && (
            <p className="dv-step__stall ac-iconline small" role="status">
              <Icon name="info" size={14} />
              <span>{t(`devices.iphone.stall.${s}`, { mac: macName })}</span>
            </p>
          )}
        </>
      ) : null}
    </Step>
  );
  // Done in a row from the start: folded once there are two. Every step after the first one ahead keeps its place.
  const first = IPHONE_STEPS.findIndex((s) => states[s] !== "done");
  const until = first < 0 ? IPHONE_STEPS.length : first;
  const done = until > 1 ? IPHONE_STEPS.slice(0, until) : [];
  const ahead = IPHONE_STEPS.slice(done.length);
  return (
    <>
      <DialogBody>
        <p className="small muted">{t("devices.iphone.lead")}</p>
        {!devices.data ? (
          devices.isError ? (
            <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />
          ) : (
            <LoadingLine width={240} />
          )
        ) : macs.length === 0 ? (
          <NeedsComputer text={t("devices.iphone.noMac")} onConnect={onConnectComputer} />
        ) : (
          <>
            <Field label={t("devices.iphone.mac")} id="dv-iphone-mac">
              <HostSelect hosts={macs} value={mac?.id ?? ""} onChange={setPicked} id="dv-iphone-mac" />
            </Field>
            {mac?.status.kind === "offline" ? (
              <p className="setup-progress setup-progress--line ac-iconline" role="status">
                <Icon name="dash" size={14} />
                <span>{t("devices.android.hostOffline", { computer: mac.name })}</span>
              </p>
            ) : (
              <>
                {/* What is done waits behind one line; the list starts at the step that is up. */}
                {done.length > 1 && (
                  <Disclosure summary={t("missions.sessions.done", { count: done.length })}>
                    <ol className="dv-steps">{done.map(step)}</ol>
                  </Disclosure>
                )}
                <ol className="dv-steps" style={{ counterReset: `dv-step ${done.length}` }}>
                  {ahead.map(step)}
                </ol>
              </>
            )}
            {ready && phone && (
              <p className="setup-progress setup-progress--line ac-iconline" role="status">
                <Icon name="check" size={14} />
                <span>{t("devices.iphone.ready", { name: phone.name })}</span>
              </p>
            )}
          </>
        )}
      </DialogBody>
      <FlowFooter onClose={onClose} onBack={onBack} note={note}>
        {ready ? (
          <Button variant="primary" onClick={onClose}>
            {t("devices.done")}
          </Button>
        ) : undefined}
      </FlowFooter>
    </>
  );
}
