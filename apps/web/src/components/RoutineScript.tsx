import type { Routine, RoutineRunScript } from "@agenteschat/client";
import { useRoutineAction, useRoutineScript } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatShortDate } from "@agenteschat/client/lib/format";
import {
  doneByScript,
  habitShown,
  habitStatus,
  routineScriptWords,
  runScriptLine,
  scriptChoices,
} from "@agenteschat/client/lib/routine-script";
import { toolWords } from "@agenteschat/client/lib/work";
import {
  Button,
  DetailsSection,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  MenuItem,
  MoreMenu,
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

export function RoutineHabitPermission({
  routine: r,
  agent,
  onSaved,
}: {
  routine: Routine;
  agent: string;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  const shown = habitShown(r);
  if (!shown?.toggle) return null;
  return (
    <DetailsSection label={t("routines.script.title")}>
      <SettingRow
        title={t("routines.script.allow")}
        id={`routine-habit-${r.id}`}
        sub={habitStatus(t, shown.script, agent, i18n.language)}
      >
        <Switch
          checked={shown.allowed}
          disabled={action.isPending}
          onCheckedChange={(on) =>
            action.mutate(
              { type: "update", id: r.id, patch: { scriptsAllowed: on } },
              { onSuccess: onSaved, onError: (error) => toast.show(errorText(t, error), "error") },
            )
          }
        />
      </SettingRow>
    </DetailsSection>
  );
}

/** Keep the record and its actions with the runs the habit handled. */
export function RoutineScriptRecord({ routine: r, title, agent }: { routine: Routine; title: string; agent: string }) {
  const { t, i18n } = useTranslation();
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const choices = scriptChoices(r);
  if (!choices?.script) return null;
  const { script, read, back } = choices;
  const words = routineScriptWords(t, script, agent, i18n.language);
  return (
    <DetailsSection
      label={t("routines.script.title")}
      title={words.title}
      actions={
        (read || back) && (
          <MoreMenu label={t("common.more")}>
            {read && (
              <MenuItem icon="code" onSelect={() => setReading(true)}>
                {t("routines.script.see")}
              </MenuItem>
            )}
            {back && (
              <MenuItem icon="sendBack" onSelect={() => setSending(true)}>
                {t(`routines.script.${back}`)}
              </MenuItem>
            )}
          </MoreMenu>
        )
      }
    >
      <p className="small">
        {script.retired && `${formatShortDate(i18n.language, script.retired.at)} · `}
        {words.line}
      </p>
      {read && (
        <ScriptCode routine={r} title={title} summary={script.summary} open={reading} onOpenChange={setReading} />
      )}
      {back && (
        <SendBack
          routine={r}
          title={title}
          agent={agent}
          testing={back === "stopTest"}
          open={sending}
          onOpenChange={setSending}
        />
      )}
    </DetailsSection>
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
  const { t, i18n } = useTranslation();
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
                <p className="small muted">
                  {t("routines.script.reads", {
                    tools: code.data.tools.map((tool) => toolWords(t, tool, i18n.language)).join(", "),
                  })}
                </p>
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
