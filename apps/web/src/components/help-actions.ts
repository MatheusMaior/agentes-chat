import { useAuthConfig } from "@agenteschat/client";
import { supportLineOf } from "@agenteschat/client/lib/errors";
import { changelogUrl, docsUrl } from "@agenteschat/i18n/docs";
import { appLocale } from "@agenteschat/i18n/locale";
import { useTranslation } from "react-i18next";
import { openFeedback } from "@/lib/feedback";
import { useToast } from "@/lib/toast";
import { useSupportChat } from "./SupportChat";

/**
 * Help's four ways out (the desktop app's Help menu): the support chat, or where it has none, the server's support
 * email or who runs it; the docs; feedback, or the chat where this server takes none; the changelog.
 */
export function useHelpActions() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const config = useAuthConfig().data;
  const support = useSupportChat();
  const locale = appLocale([i18n.language], true) ?? "en";
  const contactUs = () => {
    if (support.chat) return support.show(true);
    const line = supportLineOf(config);
    if (line === "ask") toast.show(t("support.ask"));
    else if (line) window.location.assign(`mailto:${line.email}`);
  };
  return {
    contactUs,
    helpCenter: () => window.open(docsUrl(locale), "_blank", "noopener"),
    sendFeedback: config?.feedback === true ? () => openFeedback() : contactUs,
    whatsNew: () => window.open(changelogUrl(locale), "_blank", "noopener"),
  };
}
