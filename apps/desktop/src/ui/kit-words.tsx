import { KitWords } from "@agenteschat/ui";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";

/** The kit's own words (a dialog's ×, a ⋯, "Discard changes?") in the app's language, following a change. */
export function KitText({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const words = useMemo(
    () => ({
      close: t("common.close"),
      more: t("common.more"),
      discardChanges: t("common.discardChanges"),
      discard: t("common.discard"),
      keepEditing: t("common.keepEditing"),
      noMatch: (q: string) => t("common.noMatch", { q }),
    }),
    [t],
  );
  return <KitWords value={words}>{children}</KitWords>;
}
