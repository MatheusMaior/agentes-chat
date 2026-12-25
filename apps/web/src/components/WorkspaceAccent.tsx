import { useSetOrgAccent } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  type AccentTokens,
  accentPalette,
  Button,
  ColorPicker,
  DEFAULT_ACCENT,
  Popover,
  SettingRow,
} from "@agenteschat/ui";
import { AGENT_GRADIENTS } from "@agenteschat/ui/agent/engine";
import { type CSSProperties, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { ACCENT_VARS, useTheme } from "@/lib/theme";
import { useToast } from "@/lib/toast";

/**
 * The suggestions: the agent presets' own tones, sky (the design system's blue, the default) first. Sky is named
 * outright: inside a workspace with an accent, the engine's sky is that accent.
 */
const PRESETS = Object.entries(AGENT_GRADIENTS).map(([name, [, bottom]]) => ({
  name,
  hex: name === "sky" ? DEFAULT_ACCENT : bottom,
}));

const paint = (tokens: AccentTokens) =>
  Object.fromEntries(
    Object.entries(ACCENT_VARS).map(([k, name]) => [name, tokens[k as keyof AccentTokens]]),
  ) as CSSProperties;

/** A drag in the picker says every color it passes: the one it rests on is saved. */
const REST_MS = 400;

/**
 * Settings › Workspace › "Accent color" (ADR 0193): the color the agents' frames, mentions, links and selected states
 * take for everyone here. Admins pick it in the kit's picker or from the suggestions, a mention and a link in it
 * under them as it moves, and it applies at once.
 */
export function AccentRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { resolved } = useTheme();
  const toast = useToast();
  const save = useSetOrgAccent(org.id);
  const editable = can(org, "configure");
  const saved = org.accent ?? null;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(saved ?? DEFAULT_ACCENT);
  // A suggestion picked restarts the picker on it (it keeps its own hue and saturation otherwise).
  const [pickerKey, setPickerKey] = useState(0);
  const pending = save.isPending;
  const shown = accentPalette(saved ?? DEFAULT_ACCENT)[resolved];
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);

  const commit = (accent: string | null) => {
    clearTimeout(rest.current);
    save.mutate(accent === DEFAULT_ACCENT ? null : accent, {
      onSuccess: (r) => r.accent || toast.show(t("orgAccent.reset")),
      onError: (e) => toast.show(errorText(t, e), "error"),
    });
  };

  return (
    <SettingRow title={t("orgAccent.label")}>
      <span className="settings-accent__swatch" style={{ background: shown.agent }} data-testid="accent-swatch" />
      {editable && saved && (
        <Button size="sm" type="button" variant="ghost" disabled={pending} onClick={() => commit(null)}>
          {t("orgAccent.useDefault")}
        </Button>
      )}
      {editable && (
        <Popover
          label={t("orgAccent.label")}
          className="settings-accent__pop"
          side="bottom"
          align="end"
          open={open}
          onOpenChange={(next) => {
            if (next) {
              setDraft(saved ?? DEFAULT_ACCENT);
              setPickerKey((k) => k + 1);
            }
            setOpen(next);
          }}
          trigger={
            <Button size="sm" type="button" disabled={pending}>
              {t("orgAccent.change")}
            </Button>
          }
        >
          <div className="settings-accent">
            {/* biome-ignore lint/a11y/useSemanticElements: pressable swatches, not a native fieldset */}
            <div className="newag__swatches" role="group" aria-label={t("orgAccent.suggested")}>
              {PRESETS.map(({ name, hex }) => {
                const tokens = accentPalette(hex)[resolved];
                return (
                  <button
                    key={name}
                    type="button"
                    className="newag__swatch"
                    aria-label={t(`look.colors.${name}` as "look.colors.sky")}
                    aria-pressed={draft === hex}
                    disabled={pending}
                    style={{ "--a": tokens.agent2, "--b": tokens.agent } as CSSProperties}
                    onClick={() => {
                      setDraft(hex);
                      setPickerKey((k) => k + 1);
                      commit(hex);
                    }}
                  />
                );
              })}
            </div>
            <ColorPicker
              key={pickerKey}
              value={draft}
              onChange={(hex) => {
                setDraft(hex);
                clearTimeout(rest.current);
                rest.current = setTimeout(() => commit(hex), REST_MS);
              }}
              labels={{ area: t("look.colorArea"), hue: t("look.hue"), hex: t("look.hex") }}
            />
            <p
              className="settings-accent__sample"
              style={paint(accentPalette(draft)[resolved])}
              data-testid="accent-sample"
            >
              <span className="settings-accent__mention">{t("orgAccent.sampleMention")}</span>{" "}
              <span className="settings-accent__link">{t("orgAccent.sampleLink")}</span>
            </p>
          </div>
        </Popover>
      )}
    </SettingRow>
  );
}
