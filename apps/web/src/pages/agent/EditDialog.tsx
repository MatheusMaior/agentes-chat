import { Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Field } from "@/lib/agent-edit";
import { useAgentEdit } from "./context";

/**
 * A dialog over one of the Settings tab's editors, from a row of the overview. Who may change it gets Cancel (puts its
 * fields back) and Save (the page's save, as the save bar's); everyone else reads it and closes. Closing any other way
 * is Cancel.
 */
export function EditDialog({
  open,
  onClose,
  title,
  fields,
  reverts = fields,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  fields: Field[];
  reverts?: Field[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { can, changes, edits, revert, save, saving } = useAgentEdit();
  const editable = fields.some((f) => can(f));
  // A choice that changes nothing ("Quem pode editar"'s second one with nobody picked) doesn't stay behind either.
  const dropIdle = () => {
    for (const f of reverts) if (edits[f] !== undefined && !changes.some((c) => c.field === f)) revert(f);
  };
  const cancel = () => {
    for (const c of changes) if (reverts.includes(c.field)) revert(c.key);
    dropIdle();
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && cancel()} title={title} closeLabel={t("common.close")}>
      <DialogBody>{children}</DialogBody>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={cancel}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={() =>
                void save().then((ok) => {
                  if (!ok) return;
                  dropIdle();
                  onClose();
                })
              }
            >
              {t("common.save")}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t("common.close")}</Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
