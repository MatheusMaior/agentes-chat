import type { Routine, RoutineRunScript, RoutineScript } from "@agenteschat/client";
import { useRoutineAction, useRoutineScript } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { doneByScript, habitShown, routineScriptWords, runScriptLine } from "@agenteschat/client/lib/routine-script";
import {
  Button,
  DetailsSection,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  type IconName,
  InfoHint,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./routine-script.css";

/*
 * A routine's script on its page (ADR 0317), its habit in people's words: what it is now (tested beside its agent,
 * doing the runs without AI, or back with the agent and why), its code in a dialog for whoever reads the routine's
 * instructions, and, for whoever may change the routine, the way back ("Voltar ao agente" for an active one, "Parar o
 * teste" while it is tested) and the switch that allows habits at all, "Pode virar hábito" (`habitShown`).
 */

const STATE_ICON: Record<RoutineScript["status"], IconName> = { shadow: "code", active: "bolt", retired: "sendBack" };

/** The section in the routine's details. `title`: the routine's, `agent`: its agent's name. */
export function RoutineScriptSection({ routine: r, title, agent }: { routine: Routine; title: string; agent: string }) {
  const { t } = useTranslation();
  const shown = habitShown(r);
  if (!shown) return null;
  return (
    <DetailsSection title={t("routines.script.title")}>
      {shown.script && <ScriptState routine={r} script={shown.script} title={title} agent={agent} />}
      {shown.toggle && <HabitSwitch routine={r} allowed={shown.allowed} agent={agent} />}
    </DetailsSection>
  );
}

/** Its state on one line with an ⓘ, what it did under it, then its buttons and their dialogs. */
function ScriptState({
  routine: r,
  script,
  title,
  agent,
}: {
  routine: Routine;
  script: RoutineScript;
  title: string;
  agent: string;
}) {
  const { t, i18n } = useTranslation();
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const words = routineScriptWords(t, script, agent, i18n.language);
  // Its code is for whoever reads the routine's instructions: the server leaves out the summary for anyone else.
  const readable = script.summary !== null;
  const back = r.canManage && script.status !== "retired";
  return (
    <>
      <p className="routine-script__state ac-iconline">
        <Icon name={STATE_ICON[script.status]} size={16} />
        <span>
          <b>{words.title}</b>{" "}
          <InfoHint name={t("common.about", { label: t("routines.script.title") })}>
            {t("routines.script.hint", { needed: script.needed })}
          </InfoHint>
        </span>
      </p>
      <p className="small muted">{words.line}</p>
      {(readable || back) && (
        <div className="ac-acts routine-script__acts">
          {readable && (
            <Button size="sm" icon="code" onClick={() => setReading(true)}>
              {t("routines.script.see")}
            </Button>
          )}
          {back && (
            <Button size="sm" icon="sendBack" onClick={() => setSending(true)}>
              {t(script.status === "shadow" ? "routines.script.stopTest" : "routines.script.undo")}
            </Button>
          )}
        </div>
      )}
      {readable && (
        <ScriptCode routine={r} title={title} summary={script.summary} open={reading} onOpenChange={setReading} />
      )}
      {back && (
        <SendBack
          routine={r}
          title={title}
          agent={agent}
          testing={script.status === "shadow"}
          open={sending}
          onOpenChange={setSending}
        />
      )}
    </>
  );
}

/**
 * "Pode virar hábito", off by default while habits are tried out: on, a later run may ask its agent for one; off, its
 * habit stops at once (tested or doing the runs) and its agent does every run, never asked. The line under it says
 * what turning it on lets the agent do.
 */
function HabitSwitch({ routine: r, allowed, agent }: { routine: Routine; allowed: boolean; agent: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  return (
    <SettingRow
      id={`routine-habit-${r.id}`}
      title={t("routines.script.allow")}
      sub={t("routines.script.allowLine", { name: agent })}
    >
      <Switch
        checked={allowed}
        disabled={action.isPending}
        onCheckedChange={(on) =>
          action.mutate(
            { type: "update", id: r.id, patch: { scriptsAllowed: on } },
            { onError: (error) => toast.show(errorText(t, error), "error") },
          )
        }
      />
    </SettingRow>
  );
}

/** Its code, read when the dialog opens, with the reads it names and what it does in its agent's words. */
function ScriptCode({
  routine: r,
  title,
  summary,
  open,
  onOpenChange,
}: {
  routine: Routine;
  title: string;
  summary: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const code = useRoutineScript(org.id, r.id, open);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("routines.script.codeTitle", { name: title })}
      description={summary ?? undefined}
      closeLabel={t("common.close")}
      size="lg"
    >
      <DialogBody>
        {code.isError ? (
          <ErrorState error={code.error} onRetry={() => void code.refetch()} />
        ) : code.data === undefined ? (
          <LoadingList count={3} avatar={false} />
        ) : (
          code.data && (
            <div className="routine-script__code">
              {code.data.tools.length > 0 && (
                <p className="small muted">{t("routines.script.reads", { tools: code.data.tools.join(", ") })}</p>
              )}
              <CommandBlock command={code.data.code} copied={t("common.copied")} />
            </div>
          )
        )}
      </DialogBody>
    </Dialog>
  );
}

/** "Voltar ao agente" (or "Parar o teste"), asked once: the script retires and its agent does every run again. */
function SendBack({
  routine: r,
  title,
  agent,
  testing,
  open,
  onOpenChange,
}: {
  routine: Routine;
  title: string;
  agent: string;
  testing: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(testing ? "routines.script.stopTestTitle" : "routines.script.undoTitle", { name: title })}
      description={t(testing ? "routines.script.stopTestBody" : "routines.script.undoBody", { agent })}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          loading={action.isPending}
          onClick={() =>
            action.mutate(
              { type: "undoScript", id: r.id },
              {
                onSuccess: () => {
                  onOpenChange(false);
                  toast.show(t(testing ? "routines.script.testStopped" : "routines.script.undone"));
                },
              },
            )
          }
        >
          {t(testing ? "routines.script.stopTest" : "routines.script.undo")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** What a run's script did, under the run in its routine's history; nothing for a run without one. */
export function RunScriptLine({ mark }: { mark: RoutineRunScript | undefined }) {
  const { t } = useTranslation();
  const line = runScriptLine(t, mark);
  if (!line) return null;
  return (
    <span className="routine-script__run small muted ac-iconline">
      <Icon name={doneByScript(mark) ? "bolt" : "code"} size={14} />
      <span>{line}</span>
    </span>
  );
}
