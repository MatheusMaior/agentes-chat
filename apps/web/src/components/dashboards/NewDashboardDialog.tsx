import { useCreateDashboard } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { Button, Dialog, DialogBody, DialogFooter, Field, Icon, Input, Locked, Select } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "@/pages/dashboards.css";

/**
 * New dashboard (ADR 0135 §8, §10): its name, with a line saying an agent builds one when asked in a chat, and who sees
 * it: everyone, or only the person. Someone who may not show things to the workspace (`post`) gets a private one, and the
 * dialog says so instead of asking. Creating opens the new, empty board.
 */
export function NewDashboardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("dashboards.create.title")}
      description={can(org, "post") ? undefined : t("dashboards.audience.privateHint")}
      closeLabel={t("common.close")}
      className="db-dialog"
      initialFocus={nameRef}
    >
      {open && <NewDashboardBody nameRef={nameRef} onClose={onClose} />}
    </Dialog>
  );
}

function NewDashboardBody({ nameRef, onClose }: { nameRef: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const id = useId();
  const create = useCreateDashboard(org.id);
  const [title, setTitle] = useState("");
  const mayPublish = can(org, "post");
  const [audience, setAudience] = useState<"workspace" | "private">("workspace");
  const ready = title.trim().length > 0;
  const submit = () => {
    if (!ready) return;
    create.mutate(
      {
        title: title.trim(),
        audience: mayPublish ? audience : "private",
        roleIds: [],
        editPolicy: "owner",
        editRoleIds: [],
      },
      {
        onSuccess: (board) => {
          toast.show(t("dashboards.create.created", { title: board.title }), "success");
          onClose();
          void navigate({
            to: "/org/$orgId/dashboards/$dashboardId",
            params: { orgId: org.id, dashboardId: board.id },
          });
        },
        onError: (error) => toast.show(errorText(t, error), "error"),
      },
    );
  };
  return (
    <form
      className="db-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Locked when={create.isPending}>
        <DialogBody className="db-dialog__body">
          <Field
            label={t("dashboards.create.name")}
            id={`${id}-name`}
            hint={{
              name: t("common.about", { label: t("dashboards.create.name") }),
              text: t("dashboards.create.askHint"),
            }}
          >
            <Input
              ref={nameRef}
              value={title}
              maxLength={80}
              placeholder={t("dashboards.create.namePlaceholder")}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          {mayPublish && (
            <Field
              label={t("whoSees.label")}
              id={`${id}-audience`}
              hint={{ name: t("common.about", { label: t("whoSees.label") }), text: t("widgets.exposure") }}
              example={t("widgets.exposureShort")}
            >
              <Select
                value={audience}
                onValueChange={setAudience}
                options={[
                  {
                    value: "workspace",
                    label: t(modeKey(org, "whoSees.everyone")),
                    leading: <Icon name="audienceEveryone" size={16} />,
                  },
                  { value: "private", label: t("whoSees.me"), leading: <Icon name="lock" size={16} /> },
                ]}
              />
            </Field>
          )}
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ready} loading={create.isPending}>
          {t("dashboards.create.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
