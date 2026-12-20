import { useCaptcha, useSaveCaptcha } from "@agenteschat/client";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { can } from "@agenteschat/client/lib/permissions";
import { SettingRow, Switch } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** One workspace switch under Workspace mode. Allowance and provider analytics stay in operator surfaces. */
export function CaptchaRecoverySwitch() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const settings = useCaptcha(org.id);
  const save = useSaveCaptcha(org.id);
  const toast = useToast();
  const editable = can(org, "configure") && !settingsFrozen(org, "general");
  const enabled =
    save.isPending && save.variables?.enabled !== undefined
      ? save.variables.enabled
      : (settings.data?.policy.enabled ?? true);
  return (
    <SettingRow
      id="captcha-enabled"
      title={t("settings.captcha.enabled")}
      hint={{
        name: t("common.about", { label: t("settings.captcha.enabled") }),
        text: t("settings.captcha.disclosureText"),
      }}
    >
      <Switch
        checked={enabled}
        disabled={!editable || save.isPending || !settings.data}
        aria-label={t("settings.captcha.enabled")}
        onCheckedChange={(next) =>
          save.mutate({ enabled: next }, { onError: () => toast.show(t("settings.captcha.saveFailed"), "error") })
        }
      />
    </SettingRow>
  );
}
