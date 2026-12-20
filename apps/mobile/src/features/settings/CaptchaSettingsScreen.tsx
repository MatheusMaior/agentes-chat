import { useCaptcha, useSaveCaptcha } from "@agenteschat/client";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { can } from "@agenteschat/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedRow, useToast } from "@/ui";

/** The phone's one switch after Workspace mode, with no end-user allowance dashboard. */
export function CaptchaRecoverySwitch() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const toast = useToast();
  const settings = useCaptcha(orgId);
  const save = useSaveCaptcha(orgId);
  const editable = can(org, "configure") && !settingsFrozen(org, "general");
  const enabled =
    save.isPending && save.variables?.enabled !== undefined
      ? save.variables.enabled
      : (settings.data?.policy.enabled ?? true);
  return (
    <GroupedRow
      label={t("settings.captcha.enabled")}
      hint={{
        name: t("common.about", { label: t("settings.captcha.enabled") }),
        text: t("settings.captcha.disclosureText"),
      }}
      toggle={enabled}
      disabled={!editable || save.isPending || !settings.data}
      onPress={() =>
        save.mutate(
          { enabled: !enabled },
          { onError: () => toast({ title: t("settings.captcha.saveFailed"), icon: "x" }) },
        )
      }
    />
  );
}
