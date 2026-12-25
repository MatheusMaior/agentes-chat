import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui/navigation";

/** Conversas, the first tab and the app's home (`/`): a stack whose root has the native large title. */
export default function ChatsStack() {
  const { t } = useTranslation();
  return <TabStack title={t("mobile.chats.title")} />;
}
