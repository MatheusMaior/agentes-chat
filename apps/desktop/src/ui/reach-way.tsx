/**
 * How the phone and the team get to the server here (ADR 0265 §4), shared by the first run and Settings: two rows with
 * a hairline, a bare mark in the rows' icon column (no tile) and the kit's Radio at the end, and under the chosen row its
 * own part, starting where the row's words start, with no card. Through Tailscale: the
 * official app the person installs (its download page, its app, its icon by the clock or the command to connect it),
 * read again every 2 s while it isn't on, with no time limit. Only Settings uses `onReady`. Through an address of
 * the person's own (a tunnel on this computer that leads here): its field, where the tunnel points (with Copy), and
 * what is wrong with it, inline. The app never carries Tailscale itself.
 */

import { Button, Field, Icon, Input, PixelSpinner, Radio, RadioGroup } from "@agenteschat/ui";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../app";
import {
  type AddressProblem,
  addressWords,
  type ReachWay,
  type Tailnet,
  tailscaleFrom,
  tunnelTarget,
} from "../control/local-server";
import type { Platform } from "../control/platform";
import { visibleInterval } from "../control/visible-interval";
import { CommandCopy } from "./bits";
import { TAILSCALE_MARK } from "./tailscale-mark";
import "./reach-way.css";
import { useFailed } from "./Toast";

/** How often the system's Tailscale is read while the person installs it or signs in (it is cheap). */
export const TAILSCALE_POLL_MS = 2000;

/**
 * Tailscale's mark bare, at a row's icon size (20 px), in its own black or white: a row leads with a mark, never a
 * tile (ADR 0265 §6). The 48 px tile stays for drawings (`ServerTile`).
 */
export function TailscaleGlyph() {
  return (
    <svg className="dk-tailscale dk-way__mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={TAILSCALE_MARK.solid} />
      <path d={TAILSCALE_MARK.faded} fillOpacity={0.4} />
    </svg>
  );
}

/** Connecting Tailscale where it has no app or icon of its own to open (Linux, a Mac with only its command line). */
const TAILSCALE_UP = "sudo tailscale up";

export interface ReachWayPickerProps {
  /** The way chosen; an address carries what is typed in its field so far. */
  value: ReachWay;
  onChange: (way: ReachWay) => void;
  /** This computer's system: where Tailscale gets connected (its app, its icon by the clock, the terminal). */
  platform: Platform;
  /** The system's Tailscale as last read; null: not read yet (the picker reads it). */
  tailnet: Tailnet | null;
  /** The server here's port at loopback, where a tunnel points (`status.port`); null: not known, no line. */
  port: number | null;
  /** The system's Tailscale turned on while the Tailscale row waited for it. */
  onReady?: () => void;
  /** Each read of the system's Tailscale (the screen around it may want it too). */
  onTailnet?: (tailnet: Tailnet) => void;
  /** What is wrong with the address, said under its field. */
  problem?: { why: AddressProblem; status?: number } | null;
  /** Enter in the address field (the screen's Continue). */
  onSubmit?: () => void;
  /** Run here moves the action to its footer and focuses the field after an address error. */
  installation?: { downloadStarted: boolean; address: RefObject<HTMLInputElement | null> };
  /** Settings' size. */
  compact?: boolean;
}

export function ReachWayPicker({
  value,
  onChange,
  platform,
  tailnet,
  port,
  onReady,
  onTailnet,
  problem,
  onSubmit,
  installation,
  compact = false,
}: ReachWayPickerProps) {
  const { t } = useTranslation();
  // The address typed so far stays when the person looks at Tailscale's row and comes back.
  const typed = useRef(value.kind === "address" ? value.url : "");
  if (value.kind === "address") typed.current = value.url;
  const ownField = useRef<HTMLInputElement>(null);
  const field = installation?.address ?? ownField;
  // Picked by the person (not how the screen opened): the field takes the keyboard.
  const picked = useRef(false);
  useEffect(() => {
    if (value.kind === "address" && picked.current) field.current?.focus();
  }, [value.kind, field]);

  const pick = (kind: ReachWay["kind"]) => {
    picked.current = true;
    onChange(kind === "tailscale" ? { kind: "tailscale" } : { kind: "address", url: typed.current });
  };

  const words = problem ? addressWords(problem.why, problem.status, port) : null;
  const row = (kind: ReachWay["kind"], mark: ReactNode, title: string, part: ReactNode) => (
    <div className="dk-way__item" data-way={kind} data-chosen={value.kind === kind || undefined}>
      <label className="dk-way__row" htmlFor={`way-${kind}`}>
        <span className="dk-way__glyph" aria-hidden="true">
          {mark}
        </span>
        <span className="dk-way__text">
          <b>{title}</b>
        </span>
        <Radio value={kind} id={`way-${kind}`} />
      </label>
      {value.kind === kind && <div className="dk-way__part">{part}</div>}
    </div>
  );

  return (
    <RadioGroup
      value={value.kind}
      onValueChange={pick}
      aria-label={t("desktop.reach.label")}
      className={compact ? "dk-way dk-way--compact" : "dk-way"}
    >
      {row(
        "tailscale",
        <TailscaleGlyph />,
        t("desktop.reach.tailscale"),
        <TailscalePart
          platform={platform}
          tailnet={tailnet}
          onReady={onReady}
          onTailnet={onTailnet}
          installation={installation}
        />,
      )}
      {row(
        "address",
        <Icon name="link" size={20} />,
        t("desktop.reach.address"),
        <AddressPart
          url={value.kind === "address" ? value.url : ""}
          onUrl={(url) => onChange({ kind: "address", url })}
          port={port}
          error={
            installation && problem?.why === "notHttps"
              ? t("desktop.first.run.addressFormat")
              : words
                ? t(words.key, words.values)
                : undefined
          }
          onSubmit={onSubmit}
          field={field}
        />,
      )}
    </RadioGroup>
  );
}

/**
 * Tailscale's part: what turns it on here, by what it is doing now, and while it isn't on, what it waits for with the
 * spinner. Read every 2 s with no time limit; `onReady` when it turns on.
 */
function TailscalePart({
  platform,
  tailnet,
  onReady,
  onTailnet,
  installation,
}: {
  platform: Platform;
  tailnet: Tailnet | null;
  onReady?: () => void;
  onTailnet?: (tailnet: Tailnet) => void;
  installation?: ReachWayPickerProps["installation"];
}) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const [now, setNow] = useState<Tailnet | null>(tailnet);
  const [unavailable, setUnavailable] = useState(false);
  // The newest read, for the timer (which starts again only when Tailscale turns on or off, not at every read).
  const latest = useRef(now);
  latest.current = now;
  // Its download page was opened: the person is installing it.
  const [fetching, setFetching] = useState(false);
  // The newest callbacks, for the timer that reads it.
  const ready = useRef(onReady);
  ready.current = onReady;
  const told = useRef(onTailnet);
  told.current = onTailnet;
  // A newer read from the screen around it wins over the picker's own.
  useEffect(() => {
    if (tailnet) setNow(tailnet);
  }, [tailnet]);

  const on = now?.state === "on";
  useEffect(() => {
    if (on) return;
    let live = true;
    const read = () =>
      void host
        .tailscale()
        .then((next) => {
          if (!live) return;
          const was = latest.current?.state;
          latest.current = next;
          setNow(next);
          told.current?.(next);
          // Turned on while it waited (seen off or missing before): the screen goes on by itself.
          if (next.state === "on" && (was === "off" || was === "missing")) ready.current?.();
        })
        .catch(() => {
          if (live && !latest.current) setUnavailable(true);
        });
    if (!latest.current) read();
    const stop = visibleInterval(read, TAILSCALE_POLL_MS);
    return () => {
      live = false;
      stop();
    };
  }, [host, on]);

  if (!now && installation && unavailable)
    return (
      <p className="dk-way__note dk-honest" role="alert">
        {t("desktop.first.run.tailscaleFailed")}
      </p>
    );

  if (!now)
    return (
      <p className="dk-way__line" aria-live="polite">
        <PixelSpinner size={14} color="sky" />
        <span className="dk-shimmer">{t("desktop.reach.checking")}</span>
      </p>
    );

  if (now.state === "on")
    return (
      <p className="dk-way__line dk-way__line--ok" role={installation ? "status" : undefined}>
        <Icon name="check" size={16} />
        <span>{t("desktop.reach.tailscaleOn")}</span>
      </p>
    );

  const open = (page: "download" | "app") => {
    if (page === "download") setFetching(true);
    void host.openTailscale(page).catch(failed);
  };
  const missing = now.state === "missing";
  const from = tailscaleFrom(platform, now);
  // In Run here the footer holds Download or Open. Settings keeps its inline action.
  const action =
    installation && (missing || from === "app") ? (
      <p className="dk-way__note">{t(missing ? "desktop.first.run.getTailscale" : "desktop.first.run.signIn")}</p>
    ) : missing ? (
      <span className="dk-way__acts">
        <Button size="sm" icon="download" onClick={() => open("download")}>
          {t("desktop.reach.download")}
        </Button>
      </span>
    ) : from === "app" ? (
      <span className="dk-way__acts">
        <Button size="sm" icon="external" onClick={() => open("app")}>
          {t("desktop.reach.openApp")}
        </Button>
      </span>
    ) : from === "tray" ? (
      <p className="dk-way__note">{t("desktop.reach.tray")}</p>
    ) : (
      <span className="dk-way__note">
        {t("desktop.reach.terminal")} <CommandCopy command={TAILSCALE_UP} inline />
      </span>
    );
  // Missing, the wait starts once its download page opened; installed but not on, at once.
  const waiting = !missing || (installation?.downloadStarted ?? fetching);

  return (
    <>
      {action}
      {waiting && (
        <div className="dk-way__wait">
          <p className="dk-way__now" aria-live="polite">
            <PixelSpinner size={16} color="sky" />
            {t("desktop.reach.waitNow")}
          </p>
        </div>
      )}
    </>
  );
}

/**
 * The address's part: its field ("https://…"), where the tunnel points under it with Copy, and what is wrong with it
 * in place of that line. The form is all that is checked here; where it leads is checked once the server runs.
 */
function AddressPart({
  url,
  onUrl,
  port,
  error,
  onSubmit,
  field,
}: {
  url: string;
  onUrl: (url: string) => void;
  port: number | null;
  error?: string;
  onSubmit?: () => void;
  field: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const target = tunnelTarget(port);
  return (
    <Field
      label={t("desktop.reach.addressLabel")}
      id="way-address-url"
      error={error}
      example={target ? <TunnelLine target={target} /> : undefined}
    >
      <Input
        ref={field}
        type="url"
        inputMode="url"
        placeholder="https://…"
        value={url}
        maxLength={300}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => onUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !onSubmit) return;
          e.preventDefault();
          onSubmit();
        }}
      />
    </Field>
  );
}

/** "Point it at http://127.0.0.1:4310", with Copy: where the person's tunnel on this computer leads. */
function TunnelLine({ target }: { target: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    void navigator.clipboard
      .writeText(target)
      .then(() => setCopied(true))
      .catch(() => {});
  return (
    <span className="dk-way__tunnel">
      <span>
        {t("desktop.reach.pointAt")} <span className="dk-way__target">{target}</span>
      </span>
      <button type="button" className="ac-link dk-link" onClick={copy}>
        {copied ? t("desktop.common.copied") : t("desktop.common.copy")}
      </button>
    </span>
  );
}
