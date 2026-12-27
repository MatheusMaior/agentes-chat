import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { Button, Dialog, DialogFooter } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { withAgentFace } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

interface RoutineStop {
  /** The routine's name; null where the place that stops it isn't told it (a computer's line). */
  title: string | null;
  agentId: string;
  /** It waits on its plan's or budget's limit: stopping it is "Don't run it". */
  atLimit?: boolean;
  onStop: () => void;
}

/**
 * The question before a routine's run stops, the same wherever one can be stopped: unlike an answer in a chat, which
 * Continue picks up again, that run is over. Render `dialog`; `askStop` opens it. `run`: the run at work now, null for
 * none, where Stop ends whatever the routine runs by then: the question leaves with the run it was asked about.
 */
export function useStopRoutine(run?: string | null) {
  const [asked, setAsked] = useState<(RoutineStop & { run?: string | null }) | null>(null);
  if (asked && asked.run !== run) setAsked(null);
  return {
    askStop: (stop: RoutineStop) => setAsked({ ...stop, run }),
    dialog: asked && <StopRoutineDialog {...asked} onClose={() => setAsked(null)} />,
  };
}

function StopRoutineDialog({ title, agentId, atLimit, onStop, onClose }: RoutineStop & { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title ? t("routines.stopTitle", { title }) : t("routines.stopTitleUnnamed")}
      description={
        atLimit ? t("usageCard.dontRunHint") : withAgentFace(t("routines.stopBody", agentGrammar(name)), name, agentId)
      }
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="danger"
          onClick={() => {
            onClose();
            onStop();
          }}
        >
          {t(atLimit ? "routines.usagePause.dontRun" : "routines.stop")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
