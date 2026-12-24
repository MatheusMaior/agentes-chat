/**
 * Run here's progress (ADR 0311). Progress stays in the list. Decisions stay in the footer, including
 * Tailscale's HTTPS approval and recovery after the local server is already running. A failed step says where help
 * is. Another app's database in the data folder (`foreign`) is a choice: a new database in a folder of the app's own,
 * or Quit, that folder never touched.
 */
import { Button, Icon, PixelSpinner, useNow } from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useHost } from "../../app";
import {
  addressWords,
  FAIL_TEXT,
  failedStep,
  type ReachStage,
  type ReachWay,
  type SetupStep,
  type StepChange,
  stepClock,
  stepStates,
} from "../../control/local-server";
import { CopyDetails, HereHelp, ReachProblem, ReachProgress } from "../../ui/here";
import { elapsedClock } from "../../ui/time";
import { Flow } from "./Flow";

/** How a setup on screen stands: under way, stopping after Cancel, failed, or done (with access's warning). */
export type SetupEnd = "running" | "stopping" | "failed" | "done";

export interface Setup {
  steps: SetupStep[];
  changes: StepChange[];
  /** When the step under way began. */
  activeAt: number;
  end: SetupEnd;
  /** How people will get here (null: only on this computer). */
  way: ReachWay | null;
  /** Set up already: access alone runs again (nothing to cancel). */
  reachOnly?: boolean;
  /** Failed on another app's database in the data folder (`local_server_install`'s "foreign"). */
  foreign?: boolean;
}

export function HereSetup({
  steps,
  changes,
  activeAt,
  end,
  reachOnly = false,
  foreign = false,
  port,
  dir,
  previouslyShared,
  onCancel,
  onNewDatabase,
  onRetry,
  onContinue,
  onSkipReach,
  onRetryReach,
  onChangeAddress,
}: Setup & {
  /** The server here's port at loopback: where the person's tunnel should point. */
  port: number | null;
  /** Its data folder, named when another app's database is there. */
  dir: string;
  /** A failed change can leave the previous public address in place. */
  previouslyShared: boolean;
  onCancel: () => void;
  /** "Start with a new database": a folder of the app's own, set up from the start. */
  onNewDatabase: () => void;
  onRetry: () => void;
  onContinue: () => void;
  /** "Continue locally": stop waiting on Tailscale's page; agentes.chat stays on this computer only. */
  onSkipReach: () => void;
  /** Access alone again, through the same address. */
  onRetryReach: () => void;
  /** "Change the address": back to how the phone and the team get here. */
  onChangeAddress: () => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const title = useRef<HTMLHeadingElement>(null);
  const now = useNow(end === "running" ? 1000 : false);
  const states = stepStates(steps, changes);
  // Never every step done and no button: an error with no failed step ends on the step under way.
  const failed = end === "failed" ? failedStep(steps, states) : null;
  // Access's own progress while its step runs: Tailscale's page for HTTPS shows as soon as Tailscale names it.
  const [stage, setStage] = useState<ReachStage | null>(null);
  useEffect(() => host.onLocalReach(setStage), [host]);
  // The newest warning on access (a try again adds one).
  const reachProblem = changes.findLast((c) => c.step === "reach" && c.state === "warn")?.reason;
  const address = reachProblem?.reason === "address" ? addressWords(reachProblem.why, reachProblem.status, port) : null;
  const clock = stepClock(now - activeAt);
  const approval = end === "running" && states.reach === "active" && stage?.stage === "approve";
  const reachWarned = states.reach === "warn";
  const wrong = reachProblem?.reason === "address" && reachProblem.why === "otherServer";
  const [openFailed, setOpenFailed] = useState(false);
  const openApproval = () => {
    setOpenFailed(false);
    void host.openTailscale("https").catch(() => setOpenFailed(true));
  };
  // Screen readers start where they are, at every run.
  const focusTitle = approval ? "approval" : end === "running" ? "running" : null;
  useEffect(() => {
    if (focusTitle) title.current?.focus();
  }, [focusTitle]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (end === "done") onContinue();
      else if (end !== "stopping" && !reachOnly) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [end, reachOnly, onCancel, onContinue]);

  let titleKey = "desktop.here.setting";
  let quiet: ReactNode;
  let action: ReactNode;
  if (end === "done" && reachWarned) {
    // A known mismatch needs correction. A temporary failure can be checked again as is.
    titleKey = wrong
      ? "desktop.first.run.wrongServer"
      : previouslyShared
        ? "desktop.here.running"
        : "desktop.here.settingAlmost";
    quiet = (
      <>
        <Button onClick={onContinue}>
          {t(previouslyShared ? "desktop.first.run.open" : "desktop.first.run.continueLocal")}
        </Button>
        {wrong ? (
          <Button onClick={onRetryReach} icon="refresh">
            {t("desktop.first.run.checkAgain")}
          </Button>
        ) : address ? (
          <Button onClick={onChangeAddress}>{t("desktop.first.run.changeAddress")}</Button>
        ) : null}
      </>
    );
    action = wrong ? (
      <Button variant="primary" autoFocus onClick={onChangeAddress}>
        {t("desktop.first.run.correct")}
      </Button>
    ) : (
      <Button variant="primary" icon="refresh" autoFocus onClick={onRetryReach}>
        {t("desktop.common.retry")}
      </Button>
    );
  } else if (end === "done") {
    action = (
      <Button variant="primary" autoFocus onClick={onContinue}>
        {t("desktop.first.run.open")}
      </Button>
    );
  } else {
    const cancel = !reachOnly && (
      <Button loading={end === "stopping"} onClick={onCancel}>
        {t("desktop.common.cancel")}
      </Button>
    );
    quiet = cancel;
    if (approval) {
      titleKey = "desktop.first.run.approve";
      quiet = (
        <>
          {cancel}
          <Button onClick={onSkipReach}>
            {t(previouslyShared ? "desktop.here.approveStop" : "desktop.first.run.continueLocal")}
          </Button>
        </>
      );
      action = (
        <Button variant="primary" icon="external" onClick={openApproval}>
          {t("desktop.here.approveOpen")}
        </Button>
      );
    } else if (end === "failed" && foreign) {
      titleKey = "desktop.here.settingFailed";
      quiet = <Button onClick={() => void host.quit().catch(() => {})}>{t("desktop.tray.quit")}</Button>;
      action = (
        <Button variant="primary" autoFocus onClick={onNewDatabase}>
          {t("desktop.here.newDatabase")}
        </Button>
      );
    } else if (end === "failed") {
      titleKey = "desktop.here.settingFailed";
      quiet = (
        <>
          {cancel}
          <CopyDetails size="md" />
        </>
      );
      action = (
        <Button variant="primary" icon="refresh" autoFocus onClick={onRetry}>
          {t("desktop.common.retry")}
        </Button>
      );
    }
  }

  return (
    <Flow
      screen="setup"
      step={t("desktop.first.run.flow")}
      title={t(titleKey)}
      titleRef={title}
      quiet={quiet}
      action={action}
    >
      {wrong && end === "done" ? (
        <p className="dk-first__problem dk-honest" role="alert">
          {t("desktop.first.run.wrongHelp")}
        </p>
      ) : (
        <ol className="dk-fr__steps dk-first__steps" aria-live="polite">
          {steps.map((step) => {
            const state = step === failed ? "failed" : states[step];
            // The steps as they come, never a list of the ones still ahead; ended on a problem, that problem alone.
            if (state === "todo" || (state === "done" && (failed !== null || reachWarned))) return null;
            const reachActive = step === "reach" && state === "active";
            return (
              <li key={step} className="ac-iconline" data-state={state}>
                <span className="dk-fr__stepmark" aria-hidden="true">
                  {state === "active" ? (
                    <PixelSpinner size={16} color="sky" />
                  ) : state === "done" ? (
                    <Icon name="check" size={16} />
                  ) : state === "failed" ? (
                    <Icon name="close" size={16} />
                  ) : (
                    <Icon name="alert" size={16} />
                  )}
                </span>
                <span className="dk-fr__steptext">
                  <span className="dk-fr__stepname">
                    <b className={state === "active" && !reachActive ? "dk-shimmer" : undefined}>
                      {state === "warn" && step === "reach"
                        ? t("desktop.first.run.everywhere")
                        : approval && reachActive
                          ? t("desktop.first.run.waitForApproval")
                          : t(`desktop.here.step.${step}`)}
                    </b>
                    {/* The marks are drawn: screen readers hear the state as words. The time is silent. */}
                    <span className="ac-visually-hidden">{t(`desktop.here.stepState.${state}`)}</span>
                    {state === "active" && !reachActive && clock.time && (
                      <span className="dk-fr__steptime" aria-hidden="true">
                        {elapsedClock(now - activeAt)}
                      </span>
                    )}
                  </span>
                  {/* Access waits on the person with no time limit: never slow. */}
                  {state === "active" && !reachActive && clock.slow && (
                    <span className="dk-fr__stepline">
                      {t("desktop.here.slow")} · <CopyDetails as="link" />
                    </span>
                  )}
                  {state === "failed" && (
                    <>
                      <span className="dk-honest">
                        {foreign ? t("desktop.here.foreign", { folder: dir }) : t(FAIL_TEXT[step])}
                      </span>
                      <HereHelp />
                    </>
                  )}
                  {reachActive && approval && (
                    <span className="dk-first__ask">
                      <span>
                        <Trans i18nKey="desktop.first.run.askLine" components={{ b: <b /> }} />
                      </span>
                      {openFailed && <span role="alert"> {t("desktop.first.run.tailscaleFailed")}</span>}
                    </span>
                  )}
                  {reachActive && stage && stage.stage !== "approve" && stage.stage !== "done" && (
                    <ReachProgress stage={stage} />
                  )}
                  {step === "reach" && reachProblem && !address && <ReachProblem problem={reachProblem} text="fail" />}
                  {/* Why the address didn't lead here; its ways on are the footer's. */}
                  {step === "reach" && address && end === "done" && (
                    <span className="dk-first__ask">
                      <span className="dk-honest" role="alert">
                        {t(address.key, address.values)}
                      </span>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Flow>
  );
}
