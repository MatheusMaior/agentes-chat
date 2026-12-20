import type { AppProgramInfo } from "@agenteschat/adapters/runner-control";
import { Button } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../app";
import { useToast } from "./Toast";

/** Without a system installer, give the person the next step. Only these pages open outside the app. */
export function ProgramHelp({
  row,
  fallback,
  className,
}: {
  row: AppProgramInfo;
  fallback?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const failed = () => toast(t("desktop.common.error"), "alert");
  const command = row.aptCommand;
  if (command) {
    const copy = () =>
      navigator.clipboard
        .writeText(command)
        .then(() => toast(t("desktop.common.copied"), "copy"))
        .catch(failed);
    return (
      <Button size="sm" className={className} wrap icon="copy" title={command} onClick={() => void copy()}>
        {t("desktop.tools.copyInstall")}
      </Button>
    );
  }
  if (row.state !== "manual") return null;
  const page =
    row.id === "browser"
      ? { name: "Google Chrome", url: "https://www.google.com/chrome/" }
      : row.id === "tools" && host.platform === "mac"
        ? { name: "Homebrew", url: "https://brew.sh/" }
        : row.id === "tools" && host.platform === "windows"
          ? { name: "WinGet", url: "https://learn.microsoft.com/windows/package-manager/winget/" }
          : null;
  if (!page) return fallback ?? null;
  return (
    <Button
      size="sm"
      className={className}
      wrap
      icon="external"
      onClick={() => void host.openExternal(page.url).catch(failed)}
    >
      {page.name}
    </Button>
  );
}
