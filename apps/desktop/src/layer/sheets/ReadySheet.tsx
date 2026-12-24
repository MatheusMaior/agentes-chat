/**
 * "Get this Mac ready for Acme's agents?" (route `pairOffer`, ADR 0265 §7): shown once after sign-in for a workspace
 * this computer doesn't work for yet. The card is the ask, so no system dialog follows. It names what agents get here
 * in five rows, each one's meaning behind its ⓘ, and asks nothing else: no switches (the tools start open, `pairTools`, and change in Settings), no
 * checkbox (a computer made ready opens agentes.chat at login). Get it ready pairs it with the main window's session,
 * then goes on to Prepare on a Mac with a permission still off (route `prepare`), else the sheet steps aside.
 */
import { errorText } from "@agenteschat/client/lib/errors";
import { keepWhole } from "@agenteschat/client/lib/format";
import { Button, type IconName } from "@agenteschat/ui";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import { isHereServer } from "../../control/local-server";
import { type PairTarget, pairWithSession } from "../../control/pair";
import { serverKind } from "../../control/server";
import { toolsFound } from "../../control/this-mac";
import { useLocalServer } from "../../hooks";
import { useThisComputerShape } from "../../ui/bits";
import { needsPrepare } from "../../ui/permissions";
import { hintFor, PrefRow } from "../../ui/settings";
import { ConnectArt, Sheet, SheetIcon, SheetProblem } from "./SheetFrame";

/** One thing agents get here: the sheets' row, its glyph in the rows' column, a title and what it means behind its ⓘ. */
function Line({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return <PrefRow lead={<SheetIcon icon={icon} />} title={title} hint={hintFor(t, title, children)} />;
}

export function ReadySheet({ target, onClose }: { target: PairTarget; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const shape = useThisComputerShape();
  const store = useStore();
  const snap = useSnapshot();
  const local = useLocalServer();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // On a Mac with a permission still off, Prepare comes next: this is the first of two steps.
  const [prepareNext, setPrepareNext] = useState(false);
  useEffect(() => {
    let live = true;
    void needsPrepare(host)
      .then((next) => live && setPrepareNext(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [host]);

  const org = target.name;
  // A server elsewhere that this computer already opens: getting it ready is about lending it, not about getting in.
  const kind = serverKind(target.server);
  const onlyOpens = (kind === "tailnet" || kind === "own") && !isHereServer(local, target.server);
  // Claude Code and Codex by name once a runner here found them (they are for the whole computer).
  const found = toolsFound(snap);
  const tools: string[] = [];
  if (found?.claude) tools.push(t("desktop.tools.claudeName"));
  if (found?.codex) tools.push(t("desktop.tools.codexName"));
  const code =
    tools.length === 2
      ? t("desktop.sheets.ready.codeTwo", { a: tools[0], b: tools[1] })
      : tools.length === 1
        ? t("desktop.sheets.ready.codeOne", { tool: tools[0] })
        : t("desktop.sheets.ready.codeNone");

  const allow = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await pairWithSession(host, store, target);
      // Its agents work while the app runs: open at login, always (ADR 0265 §7).
      await host.setAutostart(true).catch(() => {});
      if (await needsPrepare(host).catch(() => false))
        await host.showLayer({ screen: "prepare", org, server: target.server });
      else onClose();
    } catch (err) {
      setFailed(errorText(t, err, i18n.language));
      setBusy(false);
    }
  };

  return (
    <Sheet
      screen="ready"
      // Where this setup is only when there is a next step: the picture already says it is this computer.
      step={prepareNext ? t("desktop.sheets.step", { at: 1, total: 2 }) : undefined}
      art={<ConnectArt org={org} kind={shape} />}
      title={t("desktop.sheets.ready.title", { org })}
      // The workspace's name kept on one line: the lead breaks between words, never inside the name.
      lead={onlyOpens ? t("desktop.pair.offerOnlyIf", { org: keepWhole(org) }) : undefined}
      acts={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t("desktop.pair.notNow")}
          </Button>
          {/* Never focused first: it opens by itself after sign-in, while the person may be typing. */}
          <Button variant="primary" loading={busy} onClick={() => void allow()}>
            {t("desktop.sheets.ready.allow")}
          </Button>
        </>
      }
    >
      <div className="dk-sh__rows">
        <Line icon="globe" title={t("desktop.sheets.ready.browser")}>
          {t("desktop.sheets.ready.browserDesc")}
        </Line>
        <Line icon="apps" title={t("desktop.sheets.ready.apps")}>
          {t("desktop.sheets.ready.appsDesc")}
        </Line>
        <Line icon="code" title={t("desktop.sheets.ready.code")}>
          {code}
        </Line>
        <Line icon="lock" title={t("desktop.sheets.ready.folders")}>
          {t(host.platform === "mac" ? "desktop.sheets.ready.foldersDescMac" : "desktop.sheets.ready.foldersDesc")}
        </Line>
        <Line icon="power" title={t("desktop.sheets.ready.login")}>
          {t("desktop.sheets.ready.loginDesc")}
        </Line>
      </div>
      {failed && <SheetProblem text={failed} />}
    </Sheet>
  );
}
