import type { AppProgram, AppProgramInfo } from "@agenteschat/adapters/runner-control";
import { Button, Checkbox, ComputerIcon, Icon, PixelSpinner, ProviderLogo } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import { canInstall, programDetail, programName, SETUP_PROGRAMS, usePrograms } from "../../control/programs";
import { ProgramHelp } from "../../ui/ProgramHelp";
import { Flow } from "./Flow";

/** Optional, after the last choice and before starting the server. Leave a failed download for later without
 * repeating any that worked. When everything is here the check goes straight on. */
export function Programs({ onContinue, onBack }: { onContinue: () => void; onBack: () => void }) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const { rows, checking, check, pending, busy, failed, install } = usePrograms();
  const [excluded, setExcluded] = useState<AppProgram[]>([]);
  const [started, setStarted] = useState<AppProgram[] | null>(null);
  const left = useRef(false);
  const finish = () => {
    if (left.current) return;
    left.current = true;
    onContinue();
  };
  const missing = (rows ?? []).filter((row) => SETUP_PROGRAMS.includes(row.id) && row.state !== "ready");
  const visible = started ? (rows?.filter((row) => started.includes(row.id)) ?? []) : missing;
  const chosen = missing.filter((row) => canInstall(row) && !excluded.includes(row.id));
  const manager = chosen.find((p) => p.state !== "download")?.state;
  const manual = missing.some((row) => row.state === "manual");
  const allReady = rows && !checking && !missing.length && !started;

  useEffect(() => {
    if (allReady) finish();
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (!busy) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onBack]);

  const prepare = async () => {
    setStarted(visible.map((row) => row.id));
    if (await install(chosen)) finish();
  };
  const action =
    checking || allReady || busy ? undefined : !rows ? (
      <Button variant="primary" onClick={() => void check()}>
        {t("desktop.common.retry")}
      </Button>
    ) : chosen.length ? (
      <Button variant="primary" icon={failed.length ? "refresh" : "download"} onClick={() => void prepare()}>
        {t(failed.length ? "desktop.common.retry" : "desktop.programs.install")}
      </Button>
    ) : (
      <Button variant="primary" onClick={finish}>
        {t("desktop.common.continue")}
      </Button>
    );

  const program = (row: AppProgramInfo) => {
    const { id, state } = row;
    const name = programName(t, id);
    const working = pending.includes(id);
    const detail = working ? t("desktop.prefs.updates.installing") : programDetail(i18n.language, row);
    const title = (
      <>
        {id === "claude" || id === "codex" ? (
          <ProviderLogo id={id === "claude" ? "claude_code" : id} size="sm" />
        ) : (
          <span className="ac-brand ac-brand--sm ac-brand--mono" aria-hidden="true">
            {id === "desktop" ? (
              <ComputerIcon kind={host.platform} />
            ) : (
              <Icon name={id === "tools" ? "code" : "globe"} size={16} />
            )}
          </span>
        )}
        <span className="dk-first__rowtext">
          <b>{name}</b>
          {failed.includes(id) ? (
            <span className="dk-honest" role="alert">
              {t("desktop.programs.failed")}
            </span>
          ) : (
            detail && <small>{detail}</small>
          )}
        </span>
      </>
    );
    if (working || !canInstall(row))
      return (
        <div key={id} className="dk-first__row">
          {title}
          {working ? (
            <PixelSpinner size={16} color="sky" />
          ) : state === "ready" ? (
            <span aria-label={t("desktop.tools.found")} role="img">
              <Icon name="check" size={16} />
            </span>
          ) : state === "manual" ? (
            <ProgramHelp row={row} fallback={<span className="dk-first__hint">{t("desktop.programs.manual")}</span>} />
          ) : null}
        </div>
      );
    return (
      <label key={id} className="dk-first__pick" htmlFor={`prepare-${id}`}>
        {title}
        <Checkbox
          id={`prepare-${id}`}
          checked={!excluded.includes(id)}
          disabled={busy}
          onCheckedChange={(on) => setExcluded((list) => (on ? list.filter((item) => item !== id) : [...list, id]))}
        />
      </label>
    );
  };

  return (
    <Flow
      screen="programs"
      step={t("desktop.first.run.flow")}
      title={t("desktop.programs.title")}
      lead={t(busy ? "desktop.programs.wait" : "desktop.programs.lead")}
      onBack={busy ? undefined : onBack}
      quiet={
        busy || checking || !rows || chosen.length > 0 ? (
          <Button onClick={finish}>{t(busy ? "desktop.programs.leave" : "desktop.first.run.later")}</Button>
        ) : undefined
      }
      action={action}
    >
      {checking || allReady ? (
        <p className="dk-first__looking" role="status">
          <PixelSpinner size={16} color="sky" />
          {t("desktop.connect.checking")}
        </p>
      ) : !rows ? (
        <p className="dk-honest" role="alert">
          {t("desktop.programs.checkFailed")}
        </p>
      ) : (
        <>
          <div className="dk-first__rows" aria-live="polite">
            {visible.map(program)}
          </div>
          {(manager || manual) && !busy && (
            <p className="dk-first__hint">
              {manager &&
                t("desktop.programs.permission", {
                  manager: manager === "apt" ? "APT" : manager === "brew" ? "Homebrew" : "WinGet",
                })}
              {manager && manual && " "}
              {manual && (
                <button
                  type="button"
                  className="ac-link dk-link"
                  onClick={() => {
                    setStarted(null);
                    void check();
                  }}
                >
                  {t("desktop.tools.checkAgain")}
                </button>
              )}
            </p>
          )}
        </>
      )}
    </Flow>
  );
}
