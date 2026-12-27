/**
 * Run here (ADR 0311). The owner and the scope of access form one decision. Only the person can start
 * installation or enable access. A server managed by the terminal stays there, and once setup succeeded
 * a network retry changes access alone.
 */
import { connectLink } from "@agenteschat/client/lib/server";
import { isEmail } from "@agenteschat/client/lib/text";
import { Button, Checkbox, Field, Icon, InfoHint, Input, PixelSpinner, Segmented } from "@agenteschat/ui";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import {
  CHECK_MS,
  type ConnectProblem,
  connectOutcome,
  LOOK_MS,
  ownAddresses,
  terminalStartCommand,
} from "../../control/first-run";
import {
  hereView,
  type LocalChoice,
  type LocalPlace,
  type LocalServerStatus,
  OLD_PROCESSOR,
  type ReachWay,
  type StepChange,
  setupSteps,
} from "../../control/local-server";
import type { FirstStart } from "../../dev/first-run-start";
import { CommandCopy } from "../../ui/bits";
import { useFailed } from "../../ui/Toast";
import { shortPath } from "../../ui/time";
import { Access } from "./Access";
import { ProblemLine } from "./discovery";
import { Flow } from "./Flow";
import { Phone } from "./Phone";
import { Programs } from "./Programs";
import { HereSetup, type Setup } from "./Setup";

/** The footer submits the same form as Enter in a field. */
const OWNER_FORM = "dk-first-owner";

/** A returning owner goes straight to the saved selection. The next keystroke can change it. */
function focusPlace(form: HTMLFormElement | null) {
  form?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
}

export function RunHere({
  onBack,
  onUse,
  onConfirm,
  onLink,
  onBusy,
  start,
}: {
  onBack: () => void;
  onUse: (server: string) => Promise<void>;
  onConfirm: (server: string) => Promise<void>;
  onLink: (raw: string) => Promise<void>;
  /** The setup is on screen (Esc and the window shown again leave it there). */
  onBusy: (busy: boolean) => void;
  /** Development only: the state to open on (`?first=`). */
  start?: FirstStart | null;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const [status, setStatus] = useState<LocalServerStatus | null>(null);
  // A server (a Docker install) answering on this computer when the app doesn't run one: checked once.
  const [answering, setAnswering] = useState<string | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(
    start === "net" || start === "address" || start === "programs" ? "ana@example.com" : "",
  );
  const [usage, setUsage] = useState(true);
  const [network, setNetwork] = useState(start === "net" || start === "address");
  const [place, setPlace] = useState<LocalPlace>(network ? "everywhere" : "here");
  const [way, setWay] = useState<ReachWay>(start === "address" ? { kind: "address", url: "" } : { kind: "tailscale" });
  const [tried, setTried] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  // Keep the confirmed choice while the person prepares optional programs, including a local-only fallback.
  const [programs, setPrograms] = useState<{ where: LocalPlace; through?: ReachWay } | null>(
    start === "programs" ? { where: "here" } : null,
  );
  const [setup, setSetup] = useState<Setup | null>(null);
  const [phone, setPhone] = useState(start === "done");
  const [problem, setProblem] = useState<{ problem: ConnectProblem; host: string } | null>(null);
  const [checking, setChecking] = useState(false);
  // Access ended with a warning: the setup stays until the person read it (the main window is open already).
  const warned = useRef(false);
  // "Continue locally" on Tailscale's page: the warning that follows was the person's own choice.
  const skipped = useRef(false);
  // Set up already, only access left (its address changed after it didn't lead here): access alone runs again.
  const [settled, setSettled] = useState(false);
  const started = useRef(false);

  const read = () => {
    setReadFailed(false);
    setStatus(null);
  };
  useEffect(() => {
    if (status || readFailed) return;
    let live = true;
    // A local read and a loopback check get the same time budget as discovery. A late reply cannot replace a retry.
    const timer = setTimeout(() => {
      live = false;
      setReadFailed(true);
    }, LOOK_MS + CHECK_MS);
    const inspect = async () => {
      const local = await host.localServer();
      if (!live) return;
      // Only look for a separate Docker install when this computer has no known server.
      const other = local.installed === "none" ? await host.checkServer("http://127.0.0.1:3000") : null;
      if (!live) return;
      setAnswering(other?.ok ? other.server : null);
      setStatus(local);
      if (local.systemName) setName(local.systemName);
      if (local.installed === "app") {
        setPlace(local.reach ? "everywhere" : "here");
        if (local.way) setWay(local.way);
        setUsage(local.usage);
      }
    };
    void inspect().catch(() => {
      if (live) setReadFailed(true);
    });
    return () => {
      clearTimeout(timer);
      live = false;
    };
  }, [host, status, readFailed]);

  const busy = setup !== null || programs !== null;
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  useEffect(
    () =>
      host.onSetupStep((c) => {
        if (c.state === "warn") warned.current = true;
        setSetup((s) =>
          s ? { ...s, changes: [...s.changes, c], activeAt: c.state === "active" ? Date.now() : s.activeAt } : s,
        );
      }),
    [host],
  );

  const view = status && hereView(status, answering);
  const ask = view?.kind === "form" && view.ask;

  // The steps come back as they were: the undone setup reads as access off, the choices stay as made.
  const backToSteps = useCallback(() => {
    setSetup(null);
    void host
      .localServer()
      .then(setStatus)
      .catch(() => {});
  }, [host]);

  const runSetup = useCallback(
    async (where: LocalPlace, who: { name: string; email: string }, through?: ReachWay) => {
      // Used beyond this computer: how people get here goes with it (Tailscale unless an address was given).
      const reachWay: ReachWay | null = where === "everywhere" ? (through ?? { kind: "tailscale" }) : null;
      const choice: LocalChoice = {
        ...(ask ? { name: who.name.trim(), email: who.email.trim() } : {}),
        place: where,
        ...(reachWay ? { way: reachWay } : {}),
        usage,
      };
      setSetup({ steps: setupSteps(where), changes: [], activeAt: Date.now(), end: "running", way: reachWay });
      warned.current = false;
      skipped.current = false;
      try {
        await host.installLocalServer(choice);
        setSettled(true);
        // Shared with the phone and the team: the phone's code is next.
        if (where === "everywhere" && !warned.current) {
          setSetup(null);
          setPhone(true);
          return;
        }
        setSetup((s) => s && { ...s, end: "done" });
        if (!warned.current || skipped.current) await host.hideLayer({ afterSitePaints: true }).catch(() => {});
      } catch (e) {
        if (e === "cancelled") backToSteps();
        else if (e === OLD_PROCESSOR) {
          setStatus((s) => s && { ...s, oldProcessor: true });
          setSetup(null);
        } else
          setSetup((s) => s && { ...s, end: "failed", foreign: e === "foreign" || e === "otherApp" ? e : undefined });
      }
    },
    [host, ask, usage, backToSteps],
  );
  const startSetup = (where: LocalPlace, through?: ReachWay) => {
    if (status?.installed === "none") setPrograms({ where, through });
    else void runSetup(where, { name, email }, through);
  };

  /** Set up already: access alone runs again, through `through` (its address changed, or Try again). */
  const reachAgain = useCallback(
    async (through: ReachWay) => {
      skipped.current = false;
      setSetup({
        steps: ["reach"],
        changes: [{ step: "reach", state: "active" }],
        activeAt: Date.now(),
        end: "running",
        way: through,
        reachOnly: true,
      });
      const result = await host
        .setLocalReach(true, through)
        .catch(() => ({ ok: false as const, problem: { reason: "start" as const } }));
      if (result.ok) {
        setSetup(null);
        setPhone(true);
        return;
      }
      if (skipped.current && result.problem.reason === "stopped") {
        await host.hideLayer().catch(() => {});
        return;
      }
      const warn: StepChange = { step: "reach", state: "warn", reason: result.problem };
      setSetup((s) => s && { ...s, changes: [...s.changes, warn], end: "done" });
    },
    [host],
  );

  /** On to the setup through `through`; once set up, access alone. */
  const goOn = (through: ReachWay) => {
    if (settled) void reachAgain(through);
    else startSetup("everywhere", through);
  };

  const cancelSetup = () => {
    // After a failure the app has put everything back already.
    if (setup?.end === "failed") return backToSteps();
    setSetup((s) => s && { ...s, end: "stopping" });
    void host.cancelLocalSetup().catch(() => {
      setSetup((s) => (s?.end === "stopping" ? { ...s, end: "running" } : s));
      failed();
    });
  };

  // Development only (`?first=setup`): the setup starts at once.
  useEffect(() => {
    if (view?.kind !== "form" || started.current || start !== "setup") return;
    started.current = true;
    void runSetup("everywhere", { name: name || "Ana Souza", email: email || "ana@example.com" });
  }, [view, start, runSetup, name, email]);

  const finish = () => void host.hideLayer().catch(() => {});
  const goBack = () => {
    if (settled) finish();
    else if (network && !readFailed) setNetwork(false);
    else onBack();
  };
  // The newest `goBack` for Esc, which listens once per screen.
  const back = useRef(goBack);
  back.current = goBack;

  // Esc goes back a step (the setup and the phone's code have their own).
  const ownKeys = busy || phone;
  useEffect(() => {
    if (ownKeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      back.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ownKeys]);

  if (phone) return <Phone onDone={finish} />;

  if (setup)
    return (
      <HereSetup
        {...setup}
        port={status?.port ?? null}
        dir={status?.dir ?? ""}
        previouslyShared={!!status?.reach}
        onCancel={cancelSetup}
        onKeepData={() =>
          void host.keepLocalFolder().then(
            () => runSetup(setup.way ? "everywhere" : "here", { name, email }, setup.way ?? undefined),
            () => setSetup((s) => s && { ...s, foreign: undefined }),
          )
        }
        onNewDatabase={() =>
          void host.newLocalFolder().then(
            // The owner is known: the same choice again, in the new folder. Else back to the form, which asks for them.
            () =>
              ask
                ? runSetup(setup.way ? "everywhere" : "here", { name, email }, setup.way ?? undefined)
                : backToSteps(),
            () => setSetup((s) => s && { ...s, foreign: undefined }),
          )
        }
        onRetry={() => void runSetup(setup.way ? "everywhere" : "here", { name, email }, setup.way ?? undefined)}
        onContinue={finish}
        onSkipReach={() => {
          skipped.current = true;
          void host.stopLocalReach().catch(failed);
        }}
        onRetryReach={() => {
          if (setup.way) void reachAgain(setup.way);
        }}
        onChangeAddress={() => {
          setSetup(null);
          setNetwork(true);
        }}
      />
    );

  if (readFailed)
    return (
      <Flow
        screen="read-error"
        step={t("desktop.first.run.flow")}
        title={t("desktop.first.run.readFailed")}
        onBack={onBack}
        action={
          <Button variant="primary" icon="refresh" autoFocus onClick={read}>
            {t("desktop.common.retry")}
          </Button>
        }
      />
    );

  if (!status || !view)
    return (
      <Flow screen="loading" step={t("desktop.first.run.flow")} title={t("desktop.here.title")} onBack={onBack}>
        <p className="dk-first__looking" aria-live="polite">
          <PixelSpinner size={14} color="sky" />
          {t("desktop.first.run.checking")}
        </p>
      </Flow>
    );

  if (view.kind === "oldProcessor")
    return (
      <Flow
        screen="old-processor"
        step={t("desktop.first.run.flow")}
        title={t("desktop.oldProcessor.title")}
        lead={t("desktop.oldProcessor.server")}
        action={
          <Button variant="primary" autoFocus onClick={onBack}>
            {t("desktop.cover.otherServer")}
          </Button>
        }
      />
    );

  if (view.kind === "running")
    return (
      <Flow
        screen="running"
        step={t("desktop.first.run.flow")}
        title={t("desktop.here.running")}
        lead={t("desktop.here.runningText")}
        onBack={onBack}
        action={
          <Button variant="primary" autoFocus onClick={() => void onUse(view.server)}>
            {t("desktop.first.run.open")}
          </Button>
        }
      />
    );

  if (view.kind === "stopped")
    return (
      <Flow
        screen="stopped"
        step={t("desktop.first.run.flow")}
        title={t("desktop.here.notRunning")}
        lead={t("desktop.here.notRunningText", { path: shortPath(status.dir) })}
        onBack={onBack}
        action={
          <Button variant="primary" icon="refresh" autoFocus onClick={read}>
            {t("desktop.first.run.checkAgain")}
          </Button>
        }
      >
        {/* Installed from the terminal, so started there: the app never runs it. */}
        <CommandCopy command={terminalStartCommand(status.dir)} />
      </Flow>
    );

  if (view.kind === "already") {
    const use = async () => {
      if (view.claim) return onLink(connectLink(view.server, { claim: view.claim }));
      setChecking(true);
      const check = await host.checkServer(view.server).catch(() => ({
        ok: false as const,
        server: view.server,
        problem: "unreachable" as const,
      }));
      const outcome = connectOutcome(view.server, check, ownAddresses(status));
      setChecking(false);
      if (outcome.kind === "problem") setProblem(outcome);
      else if (outcome.kind === "use") await onUse(outcome.server);
      else await onConfirm(outcome.server);
    };
    return (
      <Flow
        screen="already"
        step={t("desktop.first.run.flow")}
        title={t("desktop.here.already")}
        // From the terminal, or the Docker install answering on this computer: how it runs, never its address.
        lead={t(status.installed === "terminal" ? "desktop.here.alreadyText" : "desktop.here.alreadyDocker")}
        onBack={onBack}
        action={
          <Button variant="primary" autoFocus loading={checking} onClick={() => void use()}>
            {t("desktop.here.useIt")}
          </Button>
        }
      >
        {problem && <ProblemLine problem={problem.problem} host={problem.host} />}
      </Flow>
    );
  }

  if (programs)
    return (
      <Programs
        onBack={() => setPrograms(null)}
        onContinue={() => {
          setPrograms(null);
          void runSetup(programs.where, { name, email }, programs.through);
        }}
      />
    );

  if (network)
    return (
      <Access
        way={way}
        onChange={setWay}
        status={status}
        settled={settled}
        onBack={goBack}
        onLocal={() => (settled ? finish() : startSetup("here"))}
        onConfirm={goOn}
      />
    );

  const nameOk = name.trim().length > 0;
  const emailOk = isEmail(email);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ask && (!nameOk || !emailOk)) {
      setTried(true);
      (nameOk ? emailInput : nameInput).current?.focus();
      return;
    }
    if (place === "everywhere") setNetwork(true);
    else startSetup("here");
  };
  const existing = status.installed === "app";
  const title = existing
    ? ask
      ? "desktop.first.run.ownerTitle"
      : "desktop.first.run.resume"
    : "desktop.first.run.installTitle";
  const action =
    place === "everywhere"
      ? "desktop.first.run.choose"
      : existing
        ? ask
          ? "desktop.first.run.createOwner"
          : "desktop.first.run.start"
        : "desktop.first.run.install";
  return (
    <Flow
      screen={ask ? "owner" : "where"}
      step={t("desktop.first.run.flow")}
      title={t(title)}
      lead={
        status.erased
          ? t("desktop.server.erased", { path: shortPath(status.erased) })
          : t(ask ? "desktop.first.run.data" : "desktop.here.again", { path: shortPath(status.dir) })
      }
      onBack={goBack}
      action={
        <Button type="submit" form={OWNER_FORM} variant="primary">
          {t(action)}
        </Button>
      }
    >
      <form id={OWNER_FORM} className="dk-first__owner" ref={ask ? undefined : focusPlace} onSubmit={submit} noValidate>
        {ask && (
          <div className="dk-first__fields">
            <Field label={t("desktop.here.name")} error={tried && !nameOk ? t("desktop.here.nameNeeded") : undefined}>
              <Input
                ref={nameInput}
                autoFocus
                value={name}
                maxLength={100}
                autoComplete="name"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field
              label={t("desktop.here.email")}
              error={tried && !emailOk ? t("desktop.here.emailNeeded") : undefined}
            >
              <Input
                ref={emailInput}
                type="email"
                inputMode="email"
                value={email}
                maxLength={254}
                autoComplete="email"
                spellCheck={false}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          </div>
        )}
        <Field group label={t("desktop.first.run.whereTitle")}>
          <Segmented<LocalPlace>
            block
            label={t("desktop.first.run.whereTitle")}
            value={place}
            onValueChange={setPlace}
            options={[
              { value: "here", label: t("desktop.first.run.hereOnly") },
              { value: "everywhere", label: t("desktop.first.run.everywhere") },
            ]}
          />
        </Field>
        <div className="dk-first__notices">
          <p className="dk-first__notice ac-iconline">
            <Icon name="computer" size={16} />
            {t("desktop.first.run.keepOpen")}
          </p>
          {ask && (
            <>
              <p className="dk-first__notice ac-iconline">
                <Icon name="code" size={16} />
                {t("desktop.first.run.commands")}
              </p>
              <div className="dk-first__check">
                <label className="ac-iconline" htmlFor="here-usage">
                  <span className="dk-first__glyph">
                    <Checkbox
                      id="here-usage"
                      aria-describedby="here-usage-description"
                      checked={usage}
                      onCheckedChange={setUsage}
                    />
                  </span>
                  {t("desktop.first.run.usage")}
                </label>
                <InfoHint
                  id="here-usage-description"
                  centred
                  name={t("common.about", { label: t("desktop.first.run.usage") })}
                >
                  {t("desktop.here.usageText")}
                </InfoHint>
              </div>
            </>
          )}
        </div>
      </form>
    </Flow>
  );
}
