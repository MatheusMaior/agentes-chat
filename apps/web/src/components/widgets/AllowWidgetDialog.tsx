import type { Widget } from "@agenteschat/client";
import { useAllowWidget, widgetAllowWords } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter } from "@agenteschat/ui";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useWidgetAgent } from "./parts";

/**
 * "Let Ada use this without asking?" (ADR 0135, addendum of 2026-12-23): what "Allow" on a failed widget lets its
 * agent use from now on, tool by tool, before anything is allowed. Allow keeps it and the widget is redone; Cancel
 * changes nothing.
 */
export function AllowWidgetDialog({
  orgId,
  widget,
  open,
  onClose,
}: {
  orgId: string;
  widget: Widget;
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const allow = useAllowWidget(orgId);
  const { name } = useWidgetAgent(widget.agentId);
  // What was read stays drawn while the dialog closes, and is what the press allows.
  const last = useRef(widget.failure?.allow ?? []);
  if (open && widget.failure?.allow?.length) last.current = widget.failure.allow;
  const words = widgetAllowWords(t, last.current, name);
  const confirm = () =>
    allow.mutate(
      { widgetId: widget.id, keys: last.current.map((a) => a.key) },
      {
        onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
        onSettled: onClose,
      },
    );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !allow.isPending && onClose()}
      title={words.title}
      description={words.body}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <ul className="wd__allow">
          {words.tools.map((tool) => (
            <li key={tool.key}>
              <p>{tool.covers}</p>
              {tool.caution && <p className="wd__caution">{tool.caution}</p>}
            </li>
          ))}
        </ul>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={allow.isPending}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={allow.isPending} onClick={confirm}>
          {t("widgets.failure.allow.action")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
