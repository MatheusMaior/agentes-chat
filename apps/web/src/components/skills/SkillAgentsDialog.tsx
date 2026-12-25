import type { Skill } from "@agenteschat/client";
import { useSkillAction } from "@agenteschat/client";
import { Button, Dialog, DialogBody, DialogFooter, Locked } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentSwitches } from "@/components/AgentSwitches";
import { useOrg } from "@/components/org-context";
import { skillTitle } from "./common";

/** "Teach another agent", from a skill's page or its row in the list: which agents know it, saved together. */
export function SkillAgentsDialog({
  skill,
  onClose,
  onSaved,
}: {
  skill: Pick<Skill, "id" | "name" | "title" | "agentIds">;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useSkillAction(org.id);
  const [who, setWho] = useState<string[]>(skill.agentIds ?? []);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const before = new Set(skill.agentIds ?? []);
    const after = new Set(who);
    const changed = [...new Set([...before, ...after])].filter((a) => before.has(a) !== after.has(a));
    setSaving(true);
    try {
      for (const agentId of changed)
        await action.mutateAsync({
          type: "assign",
          agentId,
          skills: [{ skillId: skill.id, enabled: after.has(agentId) }],
        });
      onClose();
      onSaved?.();
    } catch {
      // The app's error toast says why; the dialog stays open on what was picked.
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={t("skills.agents.dialogTitle", { name: skillTitle(skill) })}
      description={t("skills.agents.dialogText")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <Locked when={saving}>
        <DialogBody>
          <AgentSwitches value={who} onChange={setWho} />
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={saving} disabled={saving} onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
