import { type ApprovalEmailFile, useArtifact } from "@agenteschat/client";
import { fileIcon, formatBytes } from "@agenteschat/client/lib/files";
import { fileType } from "@agenteschat/ui/file-name";
import { useTranslation } from "react-i18next";
import { FileRow } from "@/components/artifacts/FileRow";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { useOrg } from "@/components/org-context";
import "./email-files.css";

/** Opens a file an email carries as files open everywhere; undefined until it is known that this person sees it. */
export function useOpenEmailFile({ id, version }: Pick<ApprovalEmailFile, "id" | "version">) {
  const { org } = useOrg();
  const viewer = useArtifactViewer();
  const seen = useArtifact(org.id, id).data;
  return id && seen ? () => viewer.open(id, version ?? undefined) : undefined;
}

/** The files that leave with an email, each by its whole name: a click opens the ones this person sees. */
export function EmailFiles({ files }: { files: ApprovalEmailFile[] | undefined }) {
  const { t } = useTranslation();
  if (!files?.length) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for a form's fields
    <div className="artifact-cards email-files" role="group" aria-label={t("issues.files.title")}>
      {files.length > 1 && <span className="email-files__count">{t("artifacts.files", { count: files.length })}</span>}
      {files.map((file, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an email's files never change, and two may have one name
        <EmailFile key={i} file={file} />
      ))}
    </div>
  );
}

function EmailFile({ file }: { file: ApprovalEmailFile }) {
  const { i18n } = useTranslation();
  const open = useOpenEmailFile(file);
  const meta = [fileType(file.name), formatBytes(i18n.language, file.size)].filter(Boolean).join(" · ");
  return <FileRow title={file.name} icon={fileIcon(file.name)} meta={meta} onOpen={open} />;
}
