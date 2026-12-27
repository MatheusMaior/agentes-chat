import { AffixInput, Button, Field } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useFilePicker } from "@/components/artifacts/Upload";
import "./file-field.css";

/** One file of a form, in the input's frame: Choose file, then its name and Change. Reading it is the caller's. */
export function FileField({
  label,
  accept,
  fileName,
  error,
  onPick,
}: {
  label: string;
  accept?: string | undefined;
  /** The picked file's name; null for none yet. */
  fileName: string | null;
  error?: string | null | undefined;
  onPick: (file: File) => void;
}) {
  const { t } = useTranslation();
  const picker = useFilePicker({ label, accept, onFiles: ([picked]) => picked && onPick(picked) });
  // A picked file reads in the kit's one-line field, read only, its name whole (it scrolls), Change inside its end.
  if (fileName)
    return (
      <Field label={label} error={error}>
        <AffixInput
          readOnly
          value={fileName}
          className="file-field"
          action={
            <Button size="sm" variant="ghost" className="file-field__pick" onClick={picker.open}>
              {t("plugins.flow.changeFile")}
            </Button>
          }
        />
        {picker.input}
      </Field>
    );
  return (
    <Field label={label} error={error} group>
      <div className="ac-input file-field__choose">
        {picker.input}
        <Button size="sm" variant="ghost" icon="upload" className="file-field__pick" onClick={picker.open}>
          {t("plugins.flow.chooseFile")}
        </Button>
      </div>
    </Field>
  );
}
