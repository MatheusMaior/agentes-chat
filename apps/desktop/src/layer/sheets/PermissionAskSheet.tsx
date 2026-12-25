/**
 * An OS permission a runner here waits on (route `permissionAsk`: an agent's command macOS refused), the first of
 * them, asked before macOS itself does (ADR 0255): what is needed and why, who asked, one button, and the steps in
 * System Settings for this macOS behind "How to allow it". Screen Recording's button raises macOS's own prompt (once a
 * run, `screen_request`), the others open their pane. Back from System Settings, what macOS says is read again where
 * it can be (Screen Recording, Full Disk Access), and an allowed one ends its wait at once, which the agent hears; for
 * the others only the person knows, so after the button "I allowed it" ends it. Before a permission macOS applies by
 * quitting the app, the sheet is kept (`setSetupState`): reopened, it says it is on and that the agent goes on. With
 * none left, the sheet goes. Not now leaves the wait (the tray keeps it).
 */
import type { OsPermission } from "@agenteschat/adapters/machine-protocol";
import { Button, ComputerPortrait, Disclosure } from "@agenteschat/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import { allowSteps, type PermissionAsk, permissionAsks, permissionOn, reopensApp } from "../../control/permissions";
import { pairedHomes } from "../../control/store";
import { useAppInfo, usePending } from "../../hooks";
import { useThisComputerShape } from "../../ui/bits";
import { useFailed } from "../../ui/Toast";
import { Sheet } from "./SheetFrame";

/** How long the sheet waits for this web view to hear of a wait the tray saw, before it goes. */
const ASK_LATE_MS = 3000;

/** The permission the sheet asked for when macOS quit the app to apply it, and who waited on it. */
interface Resumed {
  permission: OsPermission;
  agent?: string;
}

/** The kept sheet the app opened again at launch (`setupState`), and whether that was read yet. */
function useResumed(): [Resumed | null, boolean] {
  const host = useHost();
  const [resumed, setResumed] = useState<Resumed | null>(null);
  const [read, setRead] = useState(false);
  useEffect(() => {
    let live = true;
    host
      .setupState()
      .then((s) => {
        if (live && s?.resumed && s.step === "permission")
          setResumed({ permission: s.permission, ...(s.agent ? { agent: s.agent } : {}) });
      })
      .catch(() => {})
      .finally(() => live && setRead(true));
    return () => {
      live = false;
    };
  }, [host]);
  return [resumed, read];
}

export function PermissionAskSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const shape = useThisComputerShape();
  const store = useStore();
  const asks = permissionAsks(pairedHomes(useSnapshot()));
  const ask = asks[0];
  const [pending, run] = usePending<"allow" | "done">();
  const [asked, setAsked] = useState(false);
  const system = useAppInfo()?.system ?? null;
  const [resumed, resumedRead] = useResumed();
  const [resumedOn, setResumedOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!resumed) return;
    void permissionOn(host, resumed.permission)
      .then((on) => setResumedOn(on === true))
      .catch(() => setResumedOn(false));
  }, [host, resumed]);
  useEffect(() => {
    const clear = (a: PermissionAsk) =>
      store.request(a.homeId, { type: "permission.clear", permission: a.need.permission }).catch(() => {});
    const check = () => {
      for (const a of permissionAsks(pairedHomes(store.getSnapshot()))) {
        void permissionOn(host, a.need.permission)
          .then((on) => (on ? clear(a) : undefined))
          .catch(() => {});
      }
    };
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [host, store]);
  const done = useCallback(() => {
    void host.setSetupState(null).catch(() => {});
    onClose();
  }, [host, onClose]);
  // This web view's runners may hear of the wait a moment after the tray's: gone means seen once, then none left.
  const seen = useRef(false);
  if (ask) seen.current = true;
  const gone = !ask && seen.current && !resumed;
  useEffect(() => {
    if (gone) done();
  }, [gone, done]);
  const close = useRef(done);
  close.current = done;
  // Reopened with it still off and nothing waiting (the person turned nothing on): an empty sheet would stay.
  const resumedOff = resumed !== null && resumedOn === false;
  useEffect(() => {
    if (!resumedRead || (resumed && !resumedOff)) return;
    const late = setTimeout(() => {
      if (!seen.current) close.current();
    }, ASK_LATE_MS);
    return () => clearTimeout(late);
  }, [resumedRead, resumed, resumedOff]);
  const art = <ComputerPortrait kind={shape} state="online" size={48} />;
  const waiting = ask && !(resumed && resumedOn && ask.need.permission === resumed.permission);
  if (!waiting) {
    if (!resumed || !resumedOn) return null;
    const permission = t(`devices.permission.names.${resumed.permission}`);
    return (
      <Sheet
        screen="permissionOn"
        size="sm"
        art={art}
        title={t("desktop.permissionAsk.onTitle", { permission })}
        lead={
          resumed.agent ? t("desktop.permissionAsk.goesOn", { agent: resumed.agent }) : t("desktop.permissionAsk.goOn")
        }
        acts={
          <Button variant="primary" onClick={done}>
            {t("desktop.permissionAsk.ok")}
          </Button>
        }
      />
    );
  }
  const p = ask.need.permission;
  const permission = t(`devices.permission.names.${p}`);
  // Screen Recording and Full Disk Access: the app reads them itself. The others: only the person knows.
  const readable = p === "screen" || p === "disk";
  const allow = () =>
    run("allow", async () => {
      if (reopensApp(p)) {
        await host
          .setSetupState({ step: "permission", permission: p, ...(ask.agent ? { agent: ask.agent } : {}) })
          .catch(() => {});
      }
      try {
        await (p === "screen" ? host.requestScreenAccess() : host.openPrivacy(p));
        setAsked(true);
      } catch {
        failed();
      }
    });
  const iAllowed = !readable && asked;
  return (
    <Sheet
      screen="permissionAsk"
      art={art}
      title={t("desktop.permissionAsk.title", { permission })}
      lead={t(`desktop.permissionAsk.why.${p}`)}
      acts={
        <>
          <Button disabled={pending !== null} onClick={done}>
            {t("desktop.permissionAsk.later")}
          </Button>
          {iAllowed ? (
            <Button
              variant="primary"
              loading={pending === "done"}
              disabled={pending !== null}
              onClick={() =>
                void run("done", () =>
                  store.request(ask.homeId, { type: "permission.clear", permission: p }).catch(failed),
                )
              }
            >
              {t("desktop.permissionAsk.done")}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={pending === "allow"}
              disabled={pending !== null}
              onClick={() => void allow()}
            >
              {t(p === "screen" ? "desktop.pair.allow" : "desktop.prepare.openSettings")}
            </Button>
          )}
        </>
      }
    >
      {/* Who asked and the command macOS refused, then the steps in System Settings: the body's own lines, so the
          footer keeps only its buttons. */}
      {(ask.agent || ask.need.trigger) && (
        <p className="dk-sh__text dk-sh__by">
          {ask.agent && <span>{t("desktop.permissionAsk.by", { agent: ask.agent })}</span>}
          {ask.need.trigger && <code className="dk-sh__code">{ask.need.trigger}</code>}
        </p>
      )}
      <Disclosure summary={t("desktop.permissionAsk.how")} className="dk-sh__how">
        <ol className="dk-steps-list">
          {allowSteps(p, system).map((s) => (
            <li key={s.step}>
              {t(
                `desktop.permissionAsk.steps.${s.step}`,
                s.pane ? { pane: t(`desktop.permissionAsk.panes.${s.pane}`) } : {},
              )}
            </li>
          ))}
        </ol>
      </Disclosure>
    </Sheet>
  );
}
