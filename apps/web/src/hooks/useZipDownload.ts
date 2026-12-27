import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { useToast } from "@/lib/toast";

/** Downloads a zip the server makes as it sends it. It is asked about first, so a refusal is said here. */
export function useZipDownload() {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const save = async (ask: () => Promise<{ url: string; name: string }>) => {
    setBusy(true);
    try {
      const zip = await ask();
      toast.show(t("artifacts.downloading"), "info", undefined, undefined, "download");
      fileSaver.save(zip.url, zip.name);
    } catch (err) {
      toast.show(errorText(t, err), "error");
    }
    setBusy(false);
  };
  return { save, busy };
}
