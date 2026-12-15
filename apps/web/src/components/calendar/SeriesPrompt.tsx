import type { SeriesScope } from "@agenteschat/client";
import { Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";

/** "Só este / Este e os próximos / Todos" for an edit (or delete) of a recurring event. */
export function SeriesPrompt({
  open,
  action,
  changesRule,
  onPick,
  onCancel,
}: {
  open: boolean;
  action: "edit" | "delete";
  changesRule?: boolean;
  onPick: (scope: SeriesScope) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  // A single occurrence is detached from its series. It cannot carry a new repeat rule.
  const scopes: SeriesScope[] = changesRule ? ["following", "all"] : ["this", "following", "all"];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onCancel()}
      title={action === "edit" ? t("calendar.series.editTitle") : t("calendar.series.deleteTitle")}
      description={action === "edit" ? t("calendar.series.body") : t("calendar.series.deleteBody")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody className="cal-series">
        {scopes.map((scope) => (
          <Button
            key={scope}
            variant={scope !== scopes[0] ? "default" : action === "delete" ? "danger" : "primary"}
            onClick={() => onPick(scope)}
          >
            {t(`calendar.series.${scope}`)}
          </Button>
        ))}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onCancel}>{t("common.cancel")}</Button>
      </DialogFooter>
    </Dialog>
  );
}
