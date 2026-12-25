import { cleanDescription, DEVICE_DESCRIPTION_MAX } from "@agenteschat/client/lib/devices";
import { SettingRow, Textarea } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTextLimit } from "@/hooks/useTextLimit";

/**
 * A device's description ("the build Mac for the iOS app"), which its agents read with its name. Whoever may change
 * the device writes it in place, saved when the field loses focus if it changed; everyone else reads it.
 */
export function DescriptionRow({
  id,
  description,
  editable,
  onSave,
}: {
  id: string;
  description: string;
  editable: boolean;
  onSave: (description: string) => void;
}) {
  const { t } = useTranslation();
  const limit = useTextLimit(DEVICE_DESCRIPTION_MAX);
  const [draft, setDraft] = useState(description);
  // Saved here or elsewhere (another tab, a phone): the field follows unless it is being typed in.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setDraft(description);
  }, [description, typing]);
  const fieldId = `${id}-field`;
  const save = () => {
    setTyping(false);
    const clean = cleanDescription(draft);
    if (clean.length > DEVICE_DESCRIPTION_MAX) return;
    setDraft(clean);
    if (clean !== description) onSave(clean);
  };
  return (
    <SettingRow
      id={id}
      title={t("devices.description.title")}
      hint={t("devices.description.hint")}
      htmlFor={editable ? fieldId : undefined}
      status={editable ? undefined : description || t("devices.description.none")}
      under={
        editable ? (
          <Textarea
            id={fieldId}
            rows={2}
            autoGrow
            limit={limit}
            value={draft}
            placeholder={t("devices.description.placeholder")}
            onFocus={() => setTyping(true)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
          />
        ) : undefined
      }
    />
  );
}
