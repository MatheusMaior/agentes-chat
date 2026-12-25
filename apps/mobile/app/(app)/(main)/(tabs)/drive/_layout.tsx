import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui/navigation";

/** Drive: a stack whose root has the native large title. */
export default function DriveStack() {
  const { t } = useTranslation();
  return <TabStack title={t("mobile.drive.title")} />;
}
