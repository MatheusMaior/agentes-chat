import { useAuthConfig } from "@agenteschat/client";
import { changelogUrl, docsUrl } from "@agenteschat/i18n/docs";
import { appLocale } from "@agenteschat/i18n/locale";
import { useTranslation } from "react-i18next";
import type { RowMenuItem } from "@/ui";
import { router } from "@/ui/navigation";
import { openPage } from "../ai/parts";
import { type HelpRow, helpRows } from "../me/logic";
import { SUPPORT_CHAT_ROUTE } from "../me/support-chat";

/** Help as the menu's button lists it: Você's own rows, with the words and icons they have there. */
export function useHelpItems(): RowMenuItem[] {
  const { t, i18n } = useTranslation();
  const server = useAuthConfig().data;
  // The site's pages in the app's language; the support chat and the feedback form are sheets.
  const site = appLocale([i18n.language], true) ?? "en";
  const items: Record<HelpRow, RowMenuItem> = {
    contact: {
      label: t("supportChat.open"),
      icon: "comment",
      onPress: () => router.push(SUPPORT_CHAT_ROUTE as never),
    },
    docs: { label: t("mobile.me.helpCenter"), icon: "book", onPress: () => openPage(docsUrl(site)) },
    feedback: { label: t("feedback.open"), icon: "message", onPress: () => router.push("/feedback") },
    news: { label: t("mobile.me.whatsNew"), icon: "sparkle", onPress: () => openPage(changelogUrl(site)) },
  };
  return helpRows(server).map((row) => items[row]);
}
